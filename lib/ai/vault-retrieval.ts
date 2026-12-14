import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createEmbedding } from "@/lib/ai/embeddings";
import { getCapabilityConfig } from "@/lib/ai/provider-vault";

export type VaultSource = {
  id: string;
  type: "note" | "memory" | "draft";
  title: string;
  content: string;
  tags: string[];
  matchMethods: string[];
  score?: number;
  updatedAt?: string;
  reviewOnly?: boolean;
};

const MAX_NOTE_RESULTS = 5;
const MAX_MEMORY_RESULTS = 8;
const MAX_SOURCE_CHARS = 3000;
const MAX_TOTAL_CONTEXT_CHARS = 18000;

function noteQueryTokens(query: string) {
  const stop = new Set([
    "the","and","for","with","from","that","this","what","when","where","who","why","how","are","was","were","have","has","had","does","did","can","could","would","should","about","into","your","you","me","my",
    "les","des","une","un","dans","pour","avec","sur","est","sont","qui","que","quoi","comment","quand","mon","ma","mes","ton","ta","tes",
    "شنوة","شنو","كيفاش","وقتاش","علاش","وين","هذا","هذي","اللي","من","في","على","الى","إلى","مع","عن"
  ]);
  return [...new Set((query.toLocaleLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) ?? [])
    .filter(token => !stop.has(token))
    .map(token => token.slice(0, 40)))]
    .slice(0, 6);
}

function cleanContent(value: unknown) {
  return typeof value === "string" ? value.slice(0, MAX_SOURCE_CHARS) : "";
}

/**
 * Searches the authenticated user's unarchived notes and owner-approved memories.
 * Draft memories are included only when the owner explicitly opts in per request and remain review-only.
 */
export async function retrieveVaultSources(
  db: SupabaseClient,
  userId: string,
  query: string,
  includePendingReview = false,
) {
  const normalizedQuery = query.trim().slice(0, 1000);
  if (!normalizedQuery) return { sources: [] as VaultSource[], notesFound: 0, memoriesFound: 0, semanticModelsSearched: [] as string[], pendingReviewCount: 0, warnings: [] as string[] };

  const warnings: string[] = [];
  const sources = new Map<string, VaultSource>();

  // Ordinary Vault notes are user-authored content, separate from the memory approval queue.
  try {
    const base = () => db.from("notes")
      .select("id,title,content,tags,updated_at")
      .eq("user_id", userId)
      .eq("is_archived", false);
    const { data: fullText, error: fullTextError } = await base()
      .textSearch("search_vector", normalizedQuery, { type: "websearch", config: "simple" })
      .order("updated_at", { ascending: false })
      .limit(MAX_NOTE_RESULTS);
    let noteRows = fullText ?? [];
    if (fullTextError || noteRows.length === 0) {
      const tokens = noteQueryTokens(normalizedQuery);
      if (tokens.length) {
        const filters = tokens.flatMap(token => [
          "title.ilike.%" + token + "%",
          "content.ilike.%" + token + "%",
        ]);
        const { data: fallbackRows, error: fallbackError } = await base()
          .or(filters.join(","))
          .order("updated_at", { ascending: false })
          .limit(30);
        if (fallbackError) {
          if (fullTextError) throw new Error(fullTextError.message + "; token fallback failed: " + fallbackError.message);
          warnings.push("Note token fallback failed: " + fallbackError.message);
        } else {
          noteRows = (fallbackRows ?? []).map(note => ({
            ...note,
            __tokenScore: tokens.reduce((score, token) => {
              const haystack = (note.title + " " + note.content + " " + (note.tags ?? []).join(" ")).toLocaleLowerCase();
              return score + (haystack.includes(token) ? 1 : 0);
            }, 0),
          })).sort((a: any, b: any) => b.__tokenScore - a.__tokenScore || String(b.updated_at).localeCompare(String(a.updated_at))).slice(0, MAX_NOTE_RESULTS);
        }
      } else if (fullTextError) {
        throw fullTextError;
      }
    }
    for (const note of noteRows) {
      sources.set("note:" + note.id, {
        id: note.id,
        type: "note",
        title: note.title || "Untitled note",
        content: cleanContent(note.content),
        tags: Array.isArray(note.tags) ? note.tags : [],
        matchMethods: fullTextError || fullText?.length === 0 ? ["keyword-fallback"] : ["keyword"],
        updatedAt: note.updated_at ?? undefined,
      });
    }
  } catch (error) {
    warnings.push("Note search failed: " + (error instanceof Error ? error.message : "unknown error"));
  }

  // Keyword search over approved memories.
  try {
    const { data, error } = await db.rpc("search_memory_items", {
      p_user_id: userId,
      p_query: normalizedQuery,
      p_memory_type: null,
      p_limit: MAX_MEMORY_RESULTS,
    });
    if (error) throw error;
    for (const memory of data ?? []) {
      const key = "memory:" + memory.id;
      const existing = sources.get(key);
      if (existing) {
        existing.matchMethods.push("keyword");
        existing.score = Math.max(existing.score ?? 0, Number(memory.rank ?? 0));
      } else {
        sources.set(key, {
          id: memory.id,
          type: "memory",
          title: memory.title || "Untitled memory",
          content: cleanContent(memory.content),
          tags: Array.isArray(memory.tags) ? memory.tags : [],
          matchMethods: ["keyword"],
          score: Number(memory.rank ?? 0),
          updatedAt: memory.updated_at ?? undefined,
        });
      }
    }
  } catch (error) {
    warnings.push("Memory keyword search failed: " + (error instanceof Error ? error.message : "unknown error"));
  }

  // Draft content is included only when the owner explicitly opts in for this
  // particular question. Drafts are labelled review-only and never become trusted memory.
  let pendingReviewFound = 0;
  if (includePendingReview) {
    try {
      const tokens = noteQueryTokens(normalizedQuery);
      const { data, error } = await db.from("memory_items")
        .select("id,memory_type,title,content,tags,confidence,updated_at,created_at")
        .eq("user_id", userId)
        .eq("status", "draft")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      const matched = (data ?? []).map(memory => {
        const haystack = (memory.title + " " + memory.content + " " + (memory.tags ?? []).join(" ")).toLocaleLowerCase();
        const matchedTokens = tokens.filter(token => haystack.includes(token));
        return { memory, matchedTokens };
      }).filter(item => tokens.length === 0 || item.matchedTokens.length > 0)
        .sort((a,b) => b.matchedTokens.length - a.matchedTokens.length ||
          String(b.memory.created_at).localeCompare(String(a.memory.created_at)))
        .slice(0, MAX_MEMORY_RESULTS);
      pendingReviewFound = matched.length;
      for (const { memory, matchedTokens } of matched) {
        sources.set("draft:" + memory.id, {
          id: memory.id,
          type: "draft",
          title: memory.title || "Untitled pending memory",
          content: cleanContent(memory.content),
          tags: Array.isArray(memory.tags) ? memory.tags : [],
          matchMethods: ["pending-review-keyword"],
          score: matchedTokens.length,
          updatedAt: memory.updated_at ?? undefined,
          reviewOnly: true,
        });
      }
    } catch (error) {
      warnings.push("Pending draft search failed: " + (error instanceof Error ? error.message : "unknown error"));
    }
  }

  // Semantic search is useful only when there is approved memory to retrieve.
  // Avoid paying for query embeddings when the user's approved memory set is empty.
  const semanticModelsSearched: string[] = [];
  let activeMemoryCount = 0;
  try {
    const { count, error } = await db.from("memory_items")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("status", "active");
    if (error) throw error;
    activeMemoryCount = count ?? 0;
  } catch (error) {
    warnings.push("Approved memory count unavailable: " + (error instanceof Error ? error.message : "unknown error"));
  }

  if (activeMemoryCount > 0) {
    try {
      const candidates = await getCapabilityConfig(userId, "embeddings");
      if (candidates !== null && candidates.length > 0) {
        const models = [...new Set(candidates.map(candidate => candidate.model))];
        for (const model of models.slice(0, 2)) {
          try {
            const embedding = await createEmbedding(normalizedQuery, model, userId);
            if (embedding.provider === "mock") throw new Error("Mock embeddings cannot be used for production retrieval.");
            const { data, error } = await db.rpc("search_memory_semantic", {
              p_user_id: userId,
              p_query_embedding: "[" + embedding.vector.join(",") + "]",
              p_embedding_model: embedding.model,
              p_memory_type: null,
              p_limit: MAX_MEMORY_RESULTS,
              p_min_similarity: 0.18,
            });
            if (error) throw error;
            semanticModelsSearched.push(embedding.model);
            for (const memory of data ?? []) {
              const key = "memory:" + memory.id;
              const existing = sources.get(key);
              if (existing) {
                if (!existing.matchMethods.includes("semantic")) existing.matchMethods.push("semantic");
                existing.score = Math.max(existing.score ?? 0, Number(memory.similarity ?? 0));
              } else {
                sources.set(key, {
                  id: memory.id,
                  type: "memory",
                  title: memory.title || "Untitled memory",
                  content: cleanContent(memory.content),
                  tags: Array.isArray(memory.tags) ? memory.tags : [],
                  matchMethods: ["semantic"],
                  score: Number(memory.similarity ?? 0),
                  updatedAt: memory.updated_at ?? undefined,
                });
              }
            }
          } catch (error) {
            warnings.push("Semantic search (" + model + ") failed: " + (error instanceof Error ? error.message : "unknown error"));
          }
        }
      } else if (candidates === null) {
        warnings.push("No user-configured embeddings route is available; using keyword search only.");
      } else {
        warnings.push("The saved embeddings route has no usable candidates; using keyword search only.");
      }
    } catch (error) {
      warnings.push("Embedding route could not be loaded: " + (error instanceof Error ? error.message : "unknown error"));
    }
  }

  let pendingReviewCount = 0;
  try {
    const { count, error } = await db.from("memory_items")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("status", "draft");
    if (error) throw error;
    pendingReviewCount = count ?? 0;
  } catch (error) {
    warnings.push("Pending review count unavailable: " + (error instanceof Error ? error.message : "unknown error"));
  }

  const found = [...sources.values()];
  const notes = found.filter(source => source.type === "note").slice(0, MAX_NOTE_RESULTS);
  const memories = found.filter(source => source.type === "memory")
    .sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0))
    .slice(0, MAX_MEMORY_RESULTS);
  const drafts = found.filter(source => source.type === "draft")
    .sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0))
    .slice(0, MAX_MEMORY_RESULTS);
  const ordered = [...notes, ...memories, ...drafts];
  let remainingContext = MAX_TOTAL_CONTEXT_CHARS;
  const boundedSources = ordered.map(source => {
    const content = source.content.slice(0, remainingContext);
    remainingContext = Math.max(0, remainingContext - content.length);
    return { ...source, content };
  }).filter(source => source.content.length > 0 || source.title.length > 0);

  return {
    sources: boundedSources,
    notesFound: notes.length,
    memoriesFound: memories.length,
    draftsFound: drafts.length,
    pendingReviewFound,
    draftsIncluded: includePendingReview,
    semanticModelsSearched,
    pendingReviewCount,
    warnings,
  };
}
