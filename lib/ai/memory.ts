import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createEmbedding, embeddingConfig, vectorLiteral } from "@/lib/ai/embeddings";

const SENSITIVE_PATTERN = /\b(password|passcode|secret key|api key|token|private key|bank account|credit card|passport|national id|medical|diagnosis|medication|health condition|address|phone number|email address|salary|political|religious|sexual|trauma|therapy)\b/i;

export function assessMemoryApproval(input: {
  title: string;
  content: string;
  memoryType: string;
  sourceType: string;
  confidence: number;
  isSensitive?: boolean;
  forceReview?: boolean;
  trustedAssessment?: boolean;
}) {
  const detectedSensitive = input.isSensitive === true || SENSITIVE_PATTERN.test(input.title + "\n" + input.content);
  const eligibleSource = input.sourceType === "conversation" || input.sourceType === "document";
  const eligibleType = input.memoryType === "knowledge" || input.memoryType === "operational";
  const highConfidence = Number.isFinite(input.confidence) && input.confidence >= 0.95;
  // Caller-supplied confidence is untrusted. Only a future server-side classifier
  // may set trustedAssessment after a validated extraction/classification step.
  const automatic = input.trustedAssessment === true && !input.forceReview && !detectedSensitive && eligibleSource && eligibleType && highConfidence;
  return {
    status: automatic ? "active" as const : "draft" as const,
    isSensitive: detectedSensitive,
    reviewedAt: automatic ? new Date().toISOString() : null,
    reason: automatic
      ? "Hybrid policy: trusted non-sensitive knowledge/operational memory with confidence >= 0.95."
      : detectedSensitive ? "Sensitive content requires owner review."
      : !eligibleSource ? "Source type is not eligible for automatic approval."
      : !eligibleType ? "Personal, project and episodic memories require owner review."
      : !highConfidence ? "Confidence is below the 0.95 automatic-approval threshold."
      : "Trusted server-side classification is not yet enabled; owner review is required.",
  };
}

export async function embedMemoryChunks(db: SupabaseClient, userId: string, memoryId?: string, batchSize = 12) {
  const config = embeddingConfig();
  if (!config.configured) return { configured: false, embedded: 0, reason: "Embedding provider credentials are not configured." };
  let query = db.from("memory_chunks").select("id,memory_id,content").eq("user_id", userId).is("embedding", null).order("created_at").limit(Math.min(Math.max(batchSize, 1), 50));
  if (memoryId) query = query.eq("memory_id", memoryId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  let embedded = 0;
  const usedModels = new Set<string>();
  for (const chunk of data ?? []) {
    const result = await createEmbedding(chunk.content);
    if (result.vector.length !== config.dimensions) throw new Error("Embedding dimension mismatch.");
    const { error: updateError } = await db.from("memory_chunks").update({
      embedding: vectorLiteral(result.vector),
      embedding_model: result.model,
      embedded_at: new Date().toISOString(),
    }).eq("id", chunk.id).eq("user_id", userId);
    if (updateError) throw new Error(updateError.message);
    usedModels.add(result.model);
    embedded++;
  }
  return { configured: true, embedded, models: [...usedModels], dimensions: config.dimensions, provider: config.provider };
}

export async function ingestMemoryText(db: SupabaseClient, userId: string, input: {
  title: string;
  content: string;
  memoryType?: "personal"|"knowledge"|"project"|"episodic"|"operational";
  sourceType?: "manual"|"note"|"conversation"|"document"|"agent"|"system";
  sourceRef?: string;
  tags?: string[];
  confidence?: number;
  isSensitive?: boolean;
  forceReview?: boolean;
  trustedAssessment?: boolean;
}) {
  const title = input.title.trim();
  const content = input.content.trim();
  if (!title || title.length > 240) throw new Error("Title must contain 1–240 characters.");
  if (!content || content.length > 100000) throw new Error("Content must contain 1–100,000 characters.");
  const memoryType = input.memoryType ?? "knowledge";
  const sourceType = input.sourceType ?? "document";
  const confidence = Math.min(1, Math.max(0, input.confidence ?? 0.8));
  const approval = assessMemoryApproval({
    title, content, memoryType, sourceType, confidence,
    isSensitive: input.isSensitive,
    forceReview: input.forceReview,
    trustedAssessment: input.trustedAssessment,
  });
  const { data, error } = await db.from("memory_items").insert({
    user_id: userId,
    memory_type: memoryType,
    title,
    content,
    confidence,
    status: approval.status,
    reviewed_at: approval.reviewedAt,
    is_sensitive: approval.isSensitive,
    auto_approval_reason: approval.reason,
    embedding_policy: "automatic",
    source_type: sourceType,
    source_ref: input.sourceRef ?? null,
    tags: [...new Set((input.tags ?? []).map(t => t.trim()).filter(Boolean))].slice(0, 40),
    created_by: "agent",
  }).select("id,title,status,is_sensitive,auto_approval_reason,confidence").single();
  if (error) throw new Error(error.message);
  return data;
}
