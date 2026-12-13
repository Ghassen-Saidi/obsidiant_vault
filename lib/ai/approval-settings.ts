import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface ApprovalSettings {
  require_sensitive_review: boolean;
  require_personal_review: boolean;
  require_project_review: boolean;
  require_episodic_review: boolean;
  require_low_confidence_review: boolean;
  require_untrusted_source_review: boolean;
  require_document_review: boolean;
  require_conversation_review: boolean;
  require_trusted_assessment: boolean;
  minimum_auto_approval_confidence: number;
}
export const DEFAULT_APPROVAL_SETTINGS: ApprovalSettings = {
  require_sensitive_review: true,
  require_personal_review: true,
  require_project_review: true,
  require_episodic_review: true,
  require_low_confidence_review: true,
  require_untrusted_source_review: true,
  require_document_review: true,
  require_conversation_review: true,
  require_trusted_assessment: true,
  minimum_auto_approval_confidence: 0.95,
};
export async function getApprovalSettings(db: SupabaseClient, userId: string): Promise<ApprovalSettings> {
  const { data, error } = await db.from("memory_approval_settings").select("*").eq("user_id", userId).maybeSingle();
  if (error) throw new Error("Could not load memory approval settings: " + error.message);
  return { ...DEFAULT_APPROVAL_SETTINGS, ...(data ?? {}) };
}
