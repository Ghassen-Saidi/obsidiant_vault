import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createEmbedding, embeddingConfig, vectorLiteral } from "@/lib/ai/embeddings";

export async function embedMemoryChunks(db: SupabaseClient, userId: string, memoryId?: string, batchSize = 12) {
  const config = embeddingConfig();
  if (!config.configured) return { configured: false, embedded: 0, reason: "Embedding provider credentials are not configured." };
  let query = db.from("memory_chunks").select("id,memory_id,content").eq("user_id", userId).is("embedding", null).order("created_at").limit(Math.min(Math.max(batchSize, 1), 50));
  if (memoryId) query = query.eq("memory_id", memoryId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  let embedded = 0;
  for (const chunk of data ?? []) {
    const result = await createEmbedding(chunk.content);
    if (result.vector.length !== config.dimensions) throw new Error("Embedding dimension mismatch.");
    const { error: updateError } = await db.from("memory_chunks").update({
      embedding: vectorLiteral(result.vector), embedding_model: result.model, embedded_at: new Date().toISOString(),
    }).eq("id", chunk.id).eq("user_id", userId);
    if (updateError) throw new Error(updateError.message);
    embedded++;
  }
  return { configured: true, embedded, model: config.model, dimensions: config.dimensions, provider: config.provider };
}

export async function ingestMemoryText(db: SupabaseClient, userId: string, input: {
  title: string; content: string; memoryType?: "personal"|"knowledge"|"project"|"episodic"|"operational";
  sourceType?: "manual"|"note"|"conversation"|"document"|"agent"|"system";
  sourceRef?: string; tags?: string[];
}) {
  const title = input.title.trim();
  const content = input.content.trim();
  if (!title || title.length > 240) throw new Error("Title must contain 1–240 characters.");
  if (!content || content.length > 100000) throw new Error("Content must contain 1–100,000 characters.");
  const { data, error } = await db.from("memory_items").insert({
    user_id: userId, memory_type: input.memoryType ?? "knowledge", title, content,
    status: "draft", source_type: input.sourceType ?? "document", source_ref: input.sourceRef ?? null,
    tags: [...new Set((input.tags ?? []).map(t => t.trim()).filter(Boolean))].slice(0, 40), created_by: "agent",
  }).select("id,title,status").single();
  if (error) throw new Error(error.message);
  return data;
}
