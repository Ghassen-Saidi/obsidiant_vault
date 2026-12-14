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
  approved: boolean;
};

const MAX_NOTE_RESULTS = 5;
const MAX_MEMORY_RESULTS = 8;
const MAX_DRAFT_RESULTS = 5;
const MAX_SOURCE_CHARS = 3000;
const MAX_TOTAL_CONTEXT_CHARS = 18000;

const STOP_WORDS = new Set([
  "the","and","for","with","from","that","this","what","when","where","who","why","how","are","was","were","have","has","had","does","did","can","could","would","should","about","into","your","you","me","my","do","i","a","an","to","on","of","in","it","is" ,
  "les","des","une","un","dans","pour","avec","sur","est","sont","qui","que","quoi","comment","quand","mon","ma","mes","ton","ta","tes","je","tu","il","elle","nous","vous","au","aux","du","de",
  "شنوة","شنو","كيفاش","وقتاش","علاش","وين","هذا","هذي","اللي","من","في","على","الى","إلى","مع","عن","شنيا","شنية","شنوّة"
]);

function queryTokens(query: string) {
  return [...new Set((query.toLocaleLowerCase().match(/[\p{L}\p{N}-]{2,}/gu) ?? [])
    .filter(token => !STOP_WORDS.has(token))
    .map(token => token.slice(0, 40)))]
    .slice(0, 6);
}

function cleanContent(value: unknown) {
  return typeof value === "string" ? value.slice(0, MAX_SOURCE_CHARS) : "";
}

function tokenScore(record: { title: string; content: string; summary?: string | null; tags?: string[] }, tokens: string[]) {
  const haystack = (record.title + " " + record.content + " " + (record.summary ?? "") + " " + (record.tags ?? []).join(" ")).toLocaleLowerCase();
  return tokens.reduce((score, token) => score + (haystack.includes(token) ? 1 : 0), 0);
}

/**
 * Searches the authenticated user's unarchived notes, approved memories, and
 * separately labelled pending drafts. Pending drafts are exposed as untrusted
 * context for the owner's assistant, not as approved or verified knowledge.
 */
export async function retrieveVaultSources(
  db: SupabaseClient,
  userId: string,
  query: string,
  options: { includePendingDrafts?: boolean } = {},
) {
  const normalizedQuery = query.trim().slice(0, 1000);
  const empty = {
    sources: [] as VaultSource[], notesFound: 0, memoriesFound: 0,
    pendingMatches: 0, pendingReviewCount: 0,
    semanticModelsSearched: [] as string[], warnings: [] as string[],
  };
  if (!normalizedQuery) return empty;

  const warnings: string[] = [];
  const sources = new Map<string, VaultSource>();
  const tokens = queryTokens(normalizedQuery);

  // Notes are user-authored workspace content and are not part of the memory approval queue.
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
    if ((fullTextError || noteRows.length === 0) && tokens.length) {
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
        noteRows = (fallbackRows ?? [])
          .map(note => ({ ...note, __tokenScore: tokenScore(note, tokens) }))
          .filter(note => note.__tokenScore > 0)
          .sort((a: any, b: any) => b.__tokenScore - a.__tokenScore || String(b.updated_at).localeCompare(String(a.updated_at)))
          .slice(0, MAX_NOTE_RESULTS);
      }
    } else if (fullTextError && !tokens.length) {
      throw fullTextError;
    }
    for (const note of noteRows) {
      sources.set("note:" + note.id, {
        id: note.id, type: "note", title: note.title || "Untitled note",
        content: cleanContent(note.content), tags: Array.isArray(note.tags) ? note.tags : [],
        matchMethods: fullTextError || fullText?.length === 0 ? ["keyword-fallback"] : ["keyword"],
        updatedAt: note.updated_at ?? undefined, approved: true,
      });
    }
  } catch (error) {
    warnings.push("Note search failed: " + (error instanceof Error ? error.message : "unknown error"));
  }

  // Approved memory keyword search.
  try {
    const { data, error } = await db.rpc("search_memory_items", {
      p_user_id: userId, p_query: normalizedQuery, p_memory_type: null, p_limit: MAX_MEMORY_RESULTS,
    });
    if (error) throw error;
    for (const memory of data ?? []) {
      const key = "memory:" + memory.id;
      sources.set(key, {
        id: memory.id, type: "memory", title: memory.title || "Untitled memory",
        content: cleanContent(memory.content), tags: Array.isArray(memory.tags) ? memory.tags : [],
        matchMethods: ["keyword"], score: Number(memory.rank ?? 0),
        updatedAt: memory.updated_at ?? undefined, approved: true,
      });
    }
  } catch (error) {
    warnings.push("Memory keyword search failed: " + (error instanceof Error ? error.message : "unknown error"));
  }

  // Semantic search of approved memories only, versioned by embedding model.
  const semanticModelsSearched: string[] = [];
  let activeMemoryCount = 0;
  try {
    const { count, error } = await db.from("memory_items")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId).eq("status", "active");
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
              p_user_id: userId, p_query_embedding: "[" + embedding.vector.join(",") + "]",
              p_embedding_model: embedding.model, p_memory_type: null,
              p_limit: MAX_MEMORY_RESULTS, p_min_similarity: 0.18,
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
                  id: memory.id, type: "memory", title: memory.title || "Untitled memory",
                  content: cleanContent(memory.content), tags: Array.isArray(memory.tags) ? memory.tags : [],
                  matchMethods: ["semantic"], score: Number(memory.similarity ?? 0),
                  updatedAt: memory.updated_at ?? undefined, approved: true,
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

  // Pending drafts are searched separately by literal text tokens and always
  // labelled unapproved. The model may report them as submitted items, not facts.
  let pendingReviewCount = 0;
  let draftSources: VaultSource[] = [];
  try {
    const { count, error: countError } = await db.from("memory_items")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId).eq("status", "draft");
    if (countError) throw countError;
    pendingReviewCount = count ?? 0;

    if (options.includePendingDrafts && tokens.length) {
      const filters = tokens.flatMap(token => [
        "title.ilike.%" + token + "%",
        "content.ilike.%" + token + "%",
        "summary.ilike.%" + token + "%",
      ]);
      const { data, error } = await db.from("memory_items")
        .select("id,memory_type,title,content,summary,tags,source_type,classification_status,created_at,updated_at")
        .eq("user_id", userId).eq("status", "draft")
        .or(filters.join(","))
        .order("created_at", { ascending: false })
        .limit(30);
      if (error) throw error;
      draftSources = (data ?? [])
        .map(draft => ({ draft, score: tokenScore(draft, tokens) }))
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score || String(b.draft.created_at).localeCompare(String(a.draft.created_at)))
        .slice(0, MAX_DRAFT_RESULTS)
        .map(({ draft, score }) => ({
          id: draft.id, type: "draft" as const,
          title: draft.title || "Untitled pending memory",
          content: cleanContent(draft.content || draft.summary),
          tags: Array.isArray(draft.tags) ? draft.tags : [],
          matchMethods: ["pending-review-keyword"], score,
          updatedAt: draft.updated_at ?? draft.created_at ?? undefined,
          approved: false,
        }));
    }
  } catch (error) {
    warnings.push("Pending review search failed: " + (error instanceof Error ? error.message : "unknown error"));
  }

  const found = [...sources.values()];
  const notes = found.filter(source => source.type === "note").slice(0, MAX_NOTE_RESULTS);
  const memories = found.filter(source => source.type === "memory")
    .sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0))
    .slice(0, MAX_MEMORY_RESULTS);
  const ordered = [...notes, ...memories, ...draftSources];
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
    pendingMatches: draftSources.length,
    pendingReviewCount,
    semanticModelsSearched,
    warnings,
  };
}
