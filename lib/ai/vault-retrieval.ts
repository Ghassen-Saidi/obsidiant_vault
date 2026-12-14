import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createEmbedding } from "@/lib/ai/embeddings";
import { getCapabilityConfig } from "@/lib/ai/provider-vault";

export type VaultSource = {
  id: string;
  type: "note" | "memory";
  title: string;
  content: string;
  tags: string[];
  matchMethods: string[];
  score?: number;
  updatedAt?: string;
};

const MAX_NOTE_RESULTS = 5;
const MAX_MEMORY_RESULTS = 8;
const MAX_SOURCE_CHARS = 4200;

function cleanContent(value: unknown) {
  return typeof value === "string" ? value.slice(0, MAX_SOURCE_CHARS) : "";
}

/**
 * Searches the authenticated user's unarchived notes and owner-approved memories.
 * Draft memories are intentionally excluded until the owner approves them.
 */
export async function retrieveVaultSources(
  db: SupabaseClient,
  userId: string,
  query: string,
) {
  const normalizedQuery = query.trim().slice(0, 1000);
  if (!normalizedQuery) return { sources: [] as VaultSource[], notesFound: 0, memoriesFound: 0, semanticModelsSearched: [] as string[], pendingReviewCount: 0, warnings: [] as string[] };

  const warnings: string[] = [];
  const sources = new Map<string, VaultSource>();

  // Ordinary Vault notes are user-authored content, separate from the memory approval queue.
  try {
    const { data, error } = await db.from("notes")
      .select("id,title,content,tags,updated_at")
      .eq("user_id", userId)
      .eq("is_archived", false)
      .textSearch("search_vector", normalizedQuery, { type: "websearch", config: "simple" })
      .order("updated_at", { ascending: false })
      .limit(MAX_NOTE_RESULTS);
    if (error) throw error;
    for (const note of data ?? []) {
      sources.set("note:" + note.id, {
        id: note.id,
        type: "note",
        title: note.title || "Untitled note",
        content: cleanContent(note.content),
        tags: Array.isArray(note.tags) ? note.tags : [],
        matchMethods: ["keyword"],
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

  // Semantic search uses the user's saved embedding route and searches each
  // distinct model version separately because stored vectors are versioned by model.
  const semanticModelsSearched: string[] = [];
  try {
    const candidates = await getCapabilityConfig(userId, "embeddings");
    if (candidates !== null && candidates.length > 0) {
      const models = [...new Set(candidates.map(candidate => candidate.model))];
      for (const model of models.slice(0, 3)) {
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
    }
  } catch (error) {
    warnings.push("Embedding route could not be loaded: " + (error instanceof Error ? error.message : "unknown error"));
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
  const ordered = [...notes, ...memories];

  return {
    sources: ordered,
    notesFound: notes.length,
    memoriesFound: memories.length,
    semanticModelsSearched,
    pendingReviewCount,
    warnings,
  };
}
