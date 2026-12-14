import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { isIP } from "node:net";

export type ProviderName = "openrouter" | "gemini" | "groq" | "cloudflare" | "openai-compatible";
export type Capability = "reasoning" | "classification" | "embeddings" | "speech_to_text" | "text_to_speech";
export type RouteCandidate = {
  provider: ProviderName;
  apiKey: string;
  model: string;
  credentialId: string;
  metadata: Record<string, unknown>;
};

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Server-side Supabase secret key is not configured.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}
function encryptionKey() {
  const value = process.env.AI_CREDENTIALS_ENCRYPTION_KEY || "";
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error("AI_CREDENTIALS_ENCRYPTION_KEY must be a 32-byte (64-character hex) key.");
  return Buffer.from(value, "hex");
}
export function encryptSecret(secret: string) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return { encrypted_secret: encrypted.toString("base64"), encryption_iv: iv.toString("base64"), encryption_tag: cipher.getAuthTag().toString("base64") };
}
function decryptSecret(row: { encrypted_secret: string; encryption_iv: string; encryption_tag: string }) {
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(row.encryption_iv, "base64"));
  decipher.setAuthTag(Buffer.from(row.encryption_tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(row.encrypted_secret, "base64")), decipher.final()]).toString("utf8");
}

export async function authenticateVaultRequest(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return { error: "Sign in required.", status: 401 as const };
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return { error: "Supabase is not configured.", status: 503 as const };
  const authClient = createClient(url, key, { global: { headers: { Authorization: "Bearer " + token } }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data.user) return { error: "Invalid or expired session.", status: 401 as const };
  return { user: data.user, db: admin() };
}

export async function listCredentials(userId: string) {
  const { data, error } = await admin().from("ai_provider_credentials")
    .select("id,provider,label,is_enabled,priority,metadata,sharing_policy,last_tested_at,last_test_status,created_at,updated_at")
    .eq("user_id", userId).order("provider").order("priority").order("created_at");
  if (error) throw new Error(error.message);
  return data ?? [];
}

export function validateProviderBaseUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("An HTTPS base URL is required for an OpenAI-compatible provider.");
  let parsed: URL;
  try { parsed = new URL(value.trim()); } catch { throw new Error("The provider base URL is not valid."); }
  const host = parsed.hostname.toLowerCase().replaceAll("[", "").replaceAll("]", "");
  const localSuffixes = [".localhost", ".local", ".internal", ".home", ".test", ".invalid"];
  if (
    parsed.protocol !== "https:" ||
    parsed.username || parsed.password ||
    parsed.search || parsed.hash ||
    !host || isIP(host) !== 0 ||
    host === "localhost" ||
    localSuffixes.some(suffix => host.endsWith(suffix)) ||
    host === "metadata.google.internal"
  ) {
    throw new Error("Provider base URLs must use a public HTTPS DNS hostname; IP literals and local/private hostnames are blocked.");
  }
  return parsed.toString().replace(/\/$/, "");
}

export async function getCapabilityConfig(userId: string, capability: Capability): Promise<RouteCandidate[] | null> {
  const db = admin();
  const { data: route, error: routeError } = await db.from("ai_model_routes")
    .select("primary_credential_id,primary_model,fallback_chain")
    .eq("user_id", userId).eq("capability", capability).maybeSingle();
  if (routeError) throw new Error(routeError.message);
  if (!route) return null;

  // Only this user's enabled credentials are considered. Decryption stays server-side.
  const { data: rows, error } = await db.from("ai_provider_credentials")
    .select("id,provider,encrypted_secret,encryption_iv,encryption_tag,is_enabled,metadata,priority")
    .eq("user_id", userId).eq("is_enabled", true).order("priority").order("created_at");
  if (error) throw new Error(error.message);
  const byId = new Map((rows ?? []).map((row: any) => [row.id, row]));
  const primary: any = byId.get(route.primary_credential_id);
  if (!primary) throw new Error("Your saved " + capability.replaceAll("_", " ") + " route has a missing or disabled primary credential. Update or remove that route before continuing.");
  const ordered: Array<{ credential: any; model: string }> = [];
  const seen = new Set<string>();
  const add = (credential: any, model: unknown) => {
    if (!credential || typeof model !== "string" || !model.trim()) return;
    const key = credential.id + "|" + model.trim();
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push({ credential, model: model.trim() });
  };

  if (primary) add(primary, route.primary_model);

  // Automatically rotate through the owner's other enabled keys for the primary provider.
  // Explicit cross-provider/model fallbacks remain ordered after those same-provider keys.
  if (primary) {
    for (const row of rows ?? []) {
      if (row.id !== primary.id && row.provider === primary.provider) add(row, route.primary_model);
    }
  }
  const fallbacks = Array.isArray(route.fallback_chain) ? route.fallback_chain : [];
  for (const fallback of fallbacks) {
    if (!fallback || typeof fallback !== "object") throw new Error("A saved fallback entry is malformed. Edit the route before continuing.");
    const id = (fallback as any).credentialId;
    const credential = byId.get(id);
    if (!credential) throw new Error("A saved fallback credential is missing or disabled. Edit the route before continuing.");
    if (typeof (fallback as any).model !== "string" || !(fallback as any).model.trim()) throw new Error("A saved fallback model is invalid. Edit the route before continuing.");
    add(credential, (fallback as any).model);
  }

  const allCandidates: RouteCandidate[] = ordered.map(({ credential, model }) => ({
    provider: credential.provider as ProviderName,
    apiKey: decryptSecret(credential),
    model,
    credentialId: credential.id,
    metadata: (credential.metadata ?? {}) as Record<string, unknown>,
  }));

  // Keep interactive requests bounded. Try the primary key, one rotated key for
  // that provider, then one candidate per distinct fallback provider/model.
  // The full key inventory remains stored; we do not serially probe every key
  // (which could turn one memory submission into dozens of long requests).
  if (allCandidates.length <= 1) return allCandidates;
  const primaryCandidate = allCandidates[0];
  const selected: RouteCandidate[] = [primaryCandidate];
  const sameProviderBackup = allCandidates.slice(1).find(candidate =>
    candidate.provider === primaryCandidate.provider &&
    candidate.model === primaryCandidate.model &&
    candidate.credentialId !== primaryCandidate.credentialId
  );
  if (sameProviderBackup) selected.push(sameProviderBackup);

  for (const candidate of allCandidates.slice(1)) {
    if (selected.length >= 3) break;
    const sameProviderModelCount = selected.filter(item =>
      item.provider === candidate.provider && item.model === candidate.model
    ).length;
    if (sameProviderModelCount > 0) continue;
    selected.push(candidate);
  }
  return selected;
}

export async function listCapabilityRoutes(userId: string) {
  const db = admin();
  const [{ data: routes, error: routeError }, { data: credentials, error: credentialError }] = await Promise.all([
    db.from("ai_model_routes").select("id,capability,primary_credential_id,primary_model,fallback_chain,updated_at").eq("user_id", userId).order("capability"),
    db.from("ai_provider_credentials").select("id,provider,label,is_enabled,priority,metadata").eq("user_id", userId).order("provider").order("priority"),
  ]);
  if (routeError) throw new Error(routeError.message);
  if (credentialError) throw new Error(credentialError.message);
  return { routes: routes ?? [], credentials: credentials ?? [] };
}

export async function saveCapabilityRoute(userId: string, input: {
  capability: Capability;
  primaryCredentialId: string;
  primaryModel: string;
  fallbackChain: Array<{ credentialId: string; model: string }>;
}) {
  const db = admin();
  const credentialIds = [...new Set([input.primaryCredentialId, ...input.fallbackChain.map(item => item.credentialId)])];
  const { data: credentials, error } = await db.from("ai_provider_credentials")
    .select("id,provider,is_enabled").eq("user_id", userId).in("id", credentialIds);
  if (error) throw new Error(error.message);
  const byId = new Map((credentials ?? []).map((item: any) => [item.id, item]));
  for (const id of credentialIds) {
    const credential: any = byId.get(id);
    if (!credential) throw new Error("Every route credential must belong to your account.");
    if (!credential.is_enabled) throw new Error("Disabled credentials cannot be used in an AI route.");
  }
  const { data, error: writeError } = await db.from("ai_model_routes").upsert({
    user_id: userId,
    capability: input.capability,
    primary_credential_id: input.primaryCredentialId,
    primary_model: input.primaryModel.trim(),
    fallback_chain: input.fallbackChain.map(item => ({ credentialId: item.credentialId, model: item.model.trim() })),
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id,capability" })
    .select("id,capability,primary_credential_id,primary_model,fallback_chain,updated_at").single();
  if (writeError) throw new Error(writeError.message);
  return data;
}

export async function deleteCapabilityRoute(userId: string, capability: Capability) {
  const { error } = await admin().from("ai_model_routes").delete().eq("user_id", userId).eq("capability", capability);
  if (error) throw new Error(error.message);
}

export async function callProviderModels(provider: ProviderName, apiKey: string, metadata: Record<string, unknown> = {}) {
  let url = "", headers: Record<string, string> = { Authorization: "Bearer " + apiKey };
  if (provider === "openrouter") url = "https://openrouter.ai/api/v1/models";
  else if (provider === "groq") url = "https://api.groq.com/openai/v1/models";
  else if (provider === "openai-compatible") url = validateProviderBaseUrl(metadata.baseUrl) + "/models";
  else if (provider === "gemini") { url = "https://generativelanguage.googleapis.com/v1beta/models?key=" + encodeURIComponent(apiKey); headers = {}; }
  else {
    const accountId = typeof metadata.accountId === "string" ? metadata.accountId : "";
    if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("Cloudflare Account ID is required.");
    url = "https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(accountId) + "/ai/models/search";
  }
  const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error("Provider model listing failed (HTTP " + response.status + ").");
  const payload = await response.json() as any;
  if (provider === "gemini") return (payload.models ?? []).map((m: any) => ({
    id: String(m.name).replace(/^models\//, ""), name: m.displayName ?? m.name,
    description: m.description ?? "", task: (m.supportedGenerationMethods ?? []).join(","),
  }));
  if (provider === "cloudflare") return (payload.result ?? []).map((m: any) => ({
    id: m.name, name: m.name, description: m.description ?? "", task: m.task?.name ?? m.task ?? "",
  }));
  return (payload.data ?? []).map((m: any) => ({ id: m.id, name: m.name ?? m.id, description: m.description ?? "", contextLength: m.context_length ?? null }));
}

export async function providerRequest(
  provider: ProviderName, apiKey: string, model: string, body: Record<string, unknown>, metadata: Record<string, unknown> = {},
) {
  let url = "", headers: Record<string, string> = { "Content-Type": "application/json", Authorization: "Bearer " + apiKey };
  if (provider === "openrouter") url = "https://openrouter.ai/api/v1/chat/completions";
  else if (provider === "groq") url = "https://api.groq.com/openai/v1/chat/completions";
  else if (provider === "openai-compatible") url = validateProviderBaseUrl(metadata.baseUrl) + "/chat/completions";
  else if (provider === "gemini") {
    url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey);
    headers = { "Content-Type": "application/json" };
  } else {
    const accountId = typeof metadata.accountId === "string" ? metadata.accountId : "";
    if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("Cloudflare Account ID is required for this credential.");
    url = "https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(accountId) + "/ai/run/" + model.split("/").map(segment => encodeURIComponent(segment)).join("/");
  }

  const messages = Array.isArray(body.messages) ? body.messages as Array<{ role: string; content: string }> : [];
  let requestBody: Record<string, unknown>;
  if (provider === "gemini") {
    const systemText = messages.filter(message => message.role === "system").map(message => message.content).join("\n");
    const contents = messages.filter(message => message.role !== "system").map(message => ({
      role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }],
    }));
    requestBody = {
      contents,
      ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
      generationConfig: {
        temperature: typeof body.temperature === "number" ? body.temperature : 0.4,
        maxOutputTokens: typeof body.max_tokens === "number" ? body.max_tokens : 2048,
        ...((body.response_format as any)?.type === "json_object" ? { responseMimeType: "application/json" } : {}),
      },
    };
  } else if (provider === "cloudflare") {
    requestBody = { messages, max_tokens: typeof body.max_tokens === "number" ? body.max_tokens : 2048 };
  } else {
    requestBody = { ...body, model, max_tokens: typeof body.max_tokens === "number" ? body.max_tokens : 2048 };
    if (provider === "openrouter") {
      headers["HTTP-Referer"] = process.env.NEXT_PUBLIC_SITE_URL || "https://obsidiant-vault.vercel.app";
      headers["X-Title"] = "Obsidian't Vault JARVIS";
    }
  }

  const response = await fetch(url, {
    method: "POST", headers, body: JSON.stringify(requestBody), redirect: "error", signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error("Provider request failed (HTTP " + response.status + "): " + (await response.text()).slice(0, 350));
  const payload = await response.json() as any;
  if (provider === "gemini") {
    const text = payload.candidates?.[0]?.content?.parts?.map((part: any) => part.text ?? "").join("") ?? "";
    if (!text) throw new Error("Gemini response did not contain text content.");
    return { text, model, usage: payload.usageMetadata ?? null };
  }
  if (provider === "cloudflare") {
    const text = payload.result?.response ?? payload.result?.generated_text ?? payload.result?.text;
    if (typeof text !== "string" || !text.trim()) throw new Error("Cloudflare response did not contain generated text.");
    return { text, model, usage: payload.result?.usage ?? null };
  }
  const text = payload.choices?.[0]?.message?.content;
  if (typeof text !== "string") throw new Error("Provider response did not contain message content.");
  return { text, model: payload.model ?? model, usage: payload.usage ?? null };
}

export async function testCredentialForUser(userId: string, credentialId: string) {
  const db = admin();
  const { data: row, error } = await db.from("ai_provider_credentials")
    .select("id,provider,encrypted_secret,encryption_iv,encryption_tag,is_enabled,metadata")
    .eq("id", credentialId).eq("user_id", userId).single();
  if (error || !row) throw new Error("Credential not found.");
  if (!row.is_enabled) throw new Error("Credential is disabled.");
  const provider = row.provider as ProviderName, testedAt = new Date().toISOString();
  try {
    const apiKey = decryptSecret(row);
    const metadata = (row.metadata ?? {}) as Record<string, unknown>;
    const models = await callProviderModels(provider, apiKey, metadata);

    const preferences: Record<ProviderName, string[]> = {
      openrouter: ["google/gemini-2.5-flash-lite", "google/gemini-2.0-flash-lite-001", "meta-llama/llama-3.3-70b-instruct", "openai/gpt-oss-20b"],
      gemini: ["gemini-2.5-flash-lite", "gemini-2.0-flash-lite", "gemini-2.5-flash"],
      groq: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "openai/gpt-oss-20b"],
      cloudflare: ["@cf/zai-org/glm-4.7-flash", "@cf/google/gemma-4-26b-a4b-it"],
      "openai-compatible": [],
    };
    const preferred = preferences[provider];
    const generationModels = provider === "openai-compatible"
      ? models
      : models.filter((model: any) =>
          provider === "gemini"
            ? String(model.task ?? "").includes("generateContent")
            : provider === "cloudflare"
              ? /text.?generation|text generation/i.test(String(model.task ?? ""))
              : /chat|instruct|flash|gpt|llama|qwen|mistral|command/i.test(String(model.id ?? ""))
        );
    const candidates = [
      ...preferred.map(id => generationModels.find((model: any) => model.id === id)).filter(Boolean),
      ...generationModels.filter((model: any) => !preferred.includes(model.id)),
    ];
    if (!candidates.length) throw new Error("The provider accepted model discovery but exposed no suitable text-generation model for a live test.");

    let succeeded = false, lastError = "", testedModel = "";
    for (const candidate of candidates.slice(0, 4)) {
      try {
        const result = await providerRequest(provider, apiKey, candidate.id, {
          messages: [{ role: "user", content: "Reply with exactly: VAULT_PROVIDER_TEST_OK" }],
          temperature: 0, max_tokens: 24,
        }, metadata);
        if (!result.text.trim()) throw new Error("Empty inference response.");
        succeeded = true; testedModel = candidate.id; break;
      } catch (error) {
        lastError = error instanceof Error ? error.message : "Provider inference failed.";
        // Try another advertised model; custom OpenAI-compatible servers often include non-chat entries in /models.
      }
    }
    if (!succeeded) throw new Error(lastError || "No compatible text-generation model completed the live test.");

    const { error: updateError } = await db.from("ai_provider_credentials").update({
      last_tested_at: testedAt, last_test_status: "success", updated_at: testedAt,
    }).eq("id", credentialId).eq("user_id", userId);
    if (updateError) throw new Error("Provider responded, but test status could not be saved.");
    return {
      success: true, provider, modelCount: models.length, testedModel, testedAt,
      message: "Model discovery and a small live text-generation request succeeded (" + testedModel + ").",
    };
  } catch (error) {
    const { error: updateError } = await db.from("ai_provider_credentials").update({
      last_tested_at: testedAt, last_test_status: "failed", updated_at: testedAt,
    }).eq("id", credentialId).eq("user_id", userId);
    return {
      success: false, provider, testedAt,
      error: updateError ? "Test failed; status could not be saved." : error instanceof Error ? error.message : "Provider test failed.",
    };
  }
}

export async function decryptCredentialForProxy(credentialId: string, ownerId: string) {
  const { data, error } = await admin().from("ai_provider_credentials")
    .select("id,provider,encrypted_secret,encryption_iv,encryption_tag,is_enabled,metadata")
    .eq("id", credentialId).eq("user_id", ownerId).eq("is_enabled", true).single();
  if (error || !data) throw new Error("Shared credential is unavailable.");
  return { provider: data.provider as ProviderName, apiKey: decryptSecret(data), metadata: (data.metadata ?? {}) as Record<string, unknown> };
}

export async function listModelsForCredential(userId: string, credentialId: string) {
  const { data, error } = await admin().from("ai_provider_credentials")
    .select("id,provider,encrypted_secret,encryption_iv,encryption_tag,is_enabled,metadata")
    .eq("id", credentialId).eq("user_id", userId).single();
  if (error || !data || !data.is_enabled) throw new Error("Enabled credential not found.");
  return callProviderModels(data.provider as ProviderName, decryptSecret(data), (data.metadata ?? {}) as Record<string, unknown>);
}
