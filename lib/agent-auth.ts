import "server-only";
import { createHash } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createRemoteJWKSet, jwtVerify } from "jose";

export type AgentIdentity = {
  id: string | null;
  user_id: string;
  name: string;
  scopes: string[];
  client_id?: string;
  access_token?: string;
  auth_method: "oauth" | "pat";
};

let adminClient: SupabaseClient | null = null;
let remoteJwks: ReturnType<typeof createRemoteJWKSet> | null = null;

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
  if (!token || token.length < 32 || token.length > 4096) return null;
  const admin = getAgentAdminClient();
  if (!token.startsWith("ovk_live_")) {
    const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
    const resource = process.env.MCP_RESOURCE_URL;
    if (!projectUrl || !resource) return null;
    const issuer = projectUrl + "/auth/v1";
    try {
      remoteJwks ??= createRemoteJWKSet(new URL(issuer + "/.well-known/jwks.json"));
      const { payload } = await jwtVerify(token, remoteJwks, {
        issuer,
        audience: resource,
        clockTolerance: 5,
      });
      if (typeof payload.sub !== "string" || typeof payload.client_id !== "string") return null;
      const { data, error } = await admin.auth.admin.getUserById(payload.sub);
      if (error || !data.user) return null;
      return {
        id: null,
        user_id: data.user.id,
        name: "OAuth agent",
        client_id: payload.client_id,
        access_token: token,
        auth_method: "oauth",
        scopes: ["vault:read", "vault:write"],
      };
    } catch {
      // Legacy HS256 projects may not publish a verification JWK. Fall back to
      // Supabase Auth's user endpoint, then independently enforce issuer/audience.
      try {
        const { data, error } = await admin.auth.getUser(token);
        if (error || !data.user) return null;
        const claimsPart = token.split(".")[1];
        if (!claimsPart) return null;
        const claims = JSON.parse(Buffer.from(claimsPart, "base64url").toString("utf8")) as Record<string, unknown>;
        const audience = claims.aud;
        const audienceMatches = audience === resource || (Array.isArray(audience) && audience.includes(resource));
        if (claims.iss !== issuer || !audienceMatches || claims.sub !== data.user.id || typeof claims.client_id !== "string") return null;
        if (typeof claims.exp !== "number" || claims.exp <= Math.floor(Date.now() / 1000)) return null;
        return {
          id: null,
          user_id: data.user.id,
          name: "OAuth agent",
          client_id: claims.client_id,
          access_token: token,
          auth_method: "oauth",
          scopes: ["vault:read", "vault:write"],
        };
      } catch {
        return null;
      }
    }
  }
  const { data, error } = await admin
    .from("agent_tokens")
    .select("id,user_id,name,scopes")
    .eq("token_hash", hashAgentToken(token))
    .is("revoked_at", null)
    .maybeSingle();
  if (error || !data) return null;
  await admin.from("agent_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return { ...(data as AgentIdentity), auth_method: "pat" };
}

export async function recordAgentActivity(
  identity: AgentIdentity,
  action: string,
  targetType?: string,
  targetId?: string,
  details: Record<string, unknown> = {},
) {
  const admin = getAgentAdminClient();
  const { error } = await admin.from("agent_activity").insert({
    user_id: identity.user_id,
    agent_token_id: identity.id,
    client_id: identity.client_id ?? null,
    action,
    target_type: targetType ?? null,
    target_id: targetId ?? null,
    details,
  });
  // Logged, not thrown: a failed audit write must not hide a completed change from the agent.
  if (error) console.error("agent_activity insert failed:", error.message);
}

export function requireAgentScope(identity: AgentIdentity, scope: "vault:read" | "vault:write") {
  if (!identity.scopes.includes(scope)) throw new Error("This agent credential does not have the required scope: " + scope);
}

export function getAgentDataClient(identity: AgentIdentity): SupabaseClient {
  if (!identity.access_token) return getAgentAdminClient();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) throw new Error("Supabase publishable client configuration is missing.");
  return createClient(url, publishableKey, {
    global: { headers: { Authorization: "Bearer " + identity.access_token } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
