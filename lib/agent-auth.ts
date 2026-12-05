import "server-only";
import { createHash } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type AgentIdentity = {
  id: string;
  user_id: string;
  name: string;
  scopes: string[];
};

let adminClient: SupabaseClient | null = null;

export function getAgentAdminClient() {
  if (adminClient) return adminClient;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) throw new Error("MCP server is not configured: add SUPABASE_SECRET_KEY on the server.");
  adminClient = createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return adminClient;
}

export function hashAgentToken(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export async function verifyAgentToken(token?: string): Promise<AgentIdentity | null> {
  if (!token || token.length < 32 || token.length > 256) return null;
  const admin = getAgentAdminClient();
  const { data, error } = await admin
    .from("agent_tokens")
    .select("id,user_id,name,scopes")
    .eq("token_hash", hashAgentToken(token))
    .is("revoked_at", null)
    .maybeSingle();
  if (error || !data) return null;
  await admin.from("agent_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return data as AgentIdentity;
}

export async function recordAgentActivity(
  userId: string,
  tokenId: string,
  action: string,
  targetType?: string,
  targetId?: string,
  details: Record<string, unknown> = {},
) {
  const admin = getAgentAdminClient();
  await admin.from("agent_activity").insert({
    user_id: userId,
    agent_token_id: tokenId,
    action,
    target_type: targetType ?? null,
    target_id: targetId ?? null,
    details,
  });
}

export function requireAgentScope(identity: AgentIdentity, scope: "vault:read" | "vault:write") {
  if (!identity.scopes.includes(scope)) throw new Error("This agent credential does not have the required scope: " + scope);
}
