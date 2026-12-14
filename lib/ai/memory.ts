import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createEmbedding, embeddingConfig, vectorLiteral } from "@/lib/ai/embeddings";
import { getApprovalSettings } from "@/lib/ai/approval-settings";
import { classifyMemoryText } from "@/lib/ai/memory-classifier";
import { getCapabilityConfig } from "@/lib/ai/provider-vault";

export async function assessMemoryApproval(db: SupabaseClient, userId: string, input: {
  title: string; content: string; memoryType: string; sourceType: string;
  confidence: number; isSensitive?: boolean; forceReview?: boolean;
  classification: Awaited<ReturnType<typeof classifyMemoryText>>;
}) {
  const settings = await getApprovalSettings(db, userId);
  const detectedSensitive = input.isSensitive === true || input.classification.detectedSensitive;
  const confidence = input.classification.status === "complete" ? input.classification.confidence : 0;
  const trustedAssessment = input.classification.status === "complete";
  const checks: Array<{ key: string; required: boolean; reason: string }> = [
    { key: "sensitive", required: settings.require_sensitive_review && detectedSensitive, reason: "Sensitive information detected" },
    { key: "personal", required: settings.require_personal_review && input.memoryType === "personal", reason: "Personal memory category" },
    { key: "project", required: settings.require_project_review && input.memoryType === "project", reason: "Project memory category" },
    { key: "episodic", required: settings.require_episodic_review && input.memoryType === "episodic", reason: "Episodic memory category" },
    { key: "low_confidence", required: settings.require_low_confidence_review && confidence < settings.minimum_auto_approval_confidence, reason: "Confidence below your configured threshold or classifier unavailable" },
    { key: "untrusted_source", required: settings.require_untrusted_source_review && !["document","conversation"].includes(input.sourceType), reason: "Source is not in the trusted ingestion set" },
    { key: "trusted_assessment", required: settings.require_trusted_assessment && !trustedAssessment, reason: "Validated server-side classification is unavailable" },
    { key: "document", required: settings.require_document_review && input.sourceType === "document", reason: "Document source requires review" },
    { key: "conversation", required: settings.require_conversation_review && input.sourceType === "conversation", reason: "Conversation source requires review" },
    { key: "explicit_force_review", required: input.forceReview === true, reason: "Ingestion workflow explicitly requires review" },
  ];
  const required = checks.filter(item => item.required);
  const needsReview = required.length > 0;
  return {
    status: needsReview ? "draft" as const : "active" as const,
    isSensitive: detectedSensitive,
    confidence,
    reviewedAt: needsReview ? null : new Date().toISOString(),
    reason: needsReview ? required.map(item => item.reason).join("; ") : "All enabled approval requirements passed.",
    triggeredRules: required.map(item => item.key),
    settings,
  };
}

export async function embedMemoryChunks(db: SupabaseClient, userId: string, memoryId?: string, batchSize = 12) {
  const config = embeddingConfig();
  const route = await getCapabilityConfig(userId, "embeddings");
  if (route === null && !config.configured) return { configured: false, embedded: 0, reason: "Embedding provider credentials are not configured. Add an embeddings route under AI providers." };
  let query = db.from("memory_chunks").select("id,memory_id,content").eq("user_id", userId).is("embedding", null).order("created_at").limit(Math.min(Math.max(batchSize, 1), 50));
  if (memoryId) query = query.eq("memory_id", memoryId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  let embedded = 0;
  const usedModels = new Set<string>();
  for (const chunk of data ?? []) {
    const result = await createEmbedding(chunk.content, undefined, userId);
    if (result.vector.length !== config.dimensions) throw new Error("Embedding dimension mismatch.");
    const { error: updateError } = await db.from("memory_chunks").update({
      embedding: vectorLiteral(result.vector), embedding_model: result.model, embedded_at: new Date().toISOString(),
    }).eq("id", chunk.id).eq("user_id", userId);
    if (updateError) throw new Error(updateError.message);
    usedModels.add(result.model); embedded++;
  }
  return { configured: true, embedded, models: [...usedModels], dimensions: config.dimensions, provider: route?.[0]?.provider ?? config.provider };
}

export async function ingestMemoryText(db: SupabaseClient, userId: string, input: {
  title: string; content: string;
  memoryType?: "personal"|"knowledge"|"project"|"episodic"|"operational";
  sourceType?: "manual"|"note"|"conversation"|"document"|"agent"|"system";
  sourceRef?: string; tags?: string[]; isSensitive?: boolean; forceReview?: boolean;
}) {
  const title = input.title.trim(), content = input.content.trim();
  if (!title || title.length > 240) throw new Error("Title must contain 1–240 characters.");
  if (!content || content.length > 100000) throw new Error("Content must contain 1–100,000 characters.");
  const requestedCategory = input.memoryType ?? "knowledge";
  const sourceType = input.sourceType ?? "agent";
  const classification = await classifyMemoryText({ title, content, requestedCategory, userId });
  // Use the classifier's category only when the server-side structured result passed validation.
  // Otherwise preserve the user's requested category, but treat the classification as untrusted.
  const memoryType = classification.status === "complete" ? classification.category : requestedCategory;
  const approval = await assessMemoryApproval(db, userId, {
    title, content, memoryType, sourceType,
    confidence: classification.status === "complete" ? classification.confidence : 0,
    isSensitive: input.isSensitive, forceReview: input.forceReview, classification,
  });
  const { data, error } = await db.from("memory_items").insert({
    user_id: userId, memory_type: memoryType, title, content,
    confidence: approval.confidence, status: approval.status, reviewed_at: approval.reviewedAt,
    is_sensitive: approval.isSensitive, auto_approval_reason: approval.reason,
    classification_status: classification.status,
    classification_provider: classification.provider,
    classification_model: classification.model,
    classification_confidence: classification.status === "complete" ? classification.confidence : null,
    classification_labels: classification.labels,
    classification_version: classification.version,
    classification_checked_at: new Date().toISOString(),
    embedding_policy: "automatic", source_type: sourceType, source_ref: input.sourceRef ?? null,
    tags: [...new Set((input.tags ?? []).map(t => t.trim()).filter(Boolean))].slice(0, 40), created_by: "agent",
  }).select("id,title,status,is_sensitive,auto_approval_reason,confidence,classification_status,classification_provider,classification_model,classification_labels").single();
  if (error) throw new Error(error.message);
  return { ...data, classification: { status: classification.status, provider: classification.provider, model: classification.model, labels: classification.labels, languageHints: classification.languageHints, reason: classification.reason }, approval: { triggeredRules: approval.triggeredRules, reason: approval.reason } };
}
