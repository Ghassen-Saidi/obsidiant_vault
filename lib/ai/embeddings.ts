import "server-only";
import { getCapabilityConfig, validateProviderBaseUrl, type RouteCandidate } from "@/lib/ai/provider-vault";

export type EmbeddingResult = { vector: number[]; model: string; provider: string };
const MEMORY_VECTOR_DIMENSIONS = 1024;
const DEFAULT_MODEL = "Qwen/Qwen3-Embedding-0.6B";
const DEFAULT_MODELS = [DEFAULT_MODEL, "BAAI/bge-m3"];

function mockVector(text: string, dimensions: number): number[] {
  const values = new Array<number>(dimensions).fill(0);
  const tokens = text.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  for (const token of tokens) {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) hash = Math.imul(hash ^ token.charCodeAt(i), 16777619);
    const index = (hash >>> 0) % dimensions;
    values[index] += (hash & 1) ? 1 : -1;
  }
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0)) || 1;
  return values.map(value => value / norm);
}

export function embeddingConfig() {
  const provider = process.env.EMBEDDING_PROVIDER || "openai-compatible";
  const configuredModel = process.env.EMBEDDING_MODEL || "auto";
  const dimensions = Number(process.env.EMBEDDING_DIMENSIONS || MEMORY_VECTOR_DIMENSIONS);
  const baseUrl = process.env.EMBEDDING_API_BASE_URL?.replace(/\/$/, "");
  const apiKey = process.env.EMBEDDING_API_KEY;
  const candidates = (process.env.EMBEDDING_AUTO_MODELS || DEFAULT_MODELS.join(","))
    .split(",").map(value => value.trim()).filter(Boolean);
  const models = configuredModel.toLowerCase() === "auto" ? candidates : [configuredModel];
  return { provider, model: models[0] || DEFAULT_MODEL, models: models.length ? models : [DEFAULT_MODEL], dimensions, baseUrl, configured: provider === "mock" || Boolean(baseUrl && apiKey) };
}

function validateDimensions(dimensions: number) {
  if (!Number.isInteger(dimensions) || dimensions !== MEMORY_VECTOR_DIMENSIONS) throw new Error("The Vault memory_chunks column stores vector(1024); configure the embedding provider to return exactly 1024 dimensions.");
}

async function parseEmbedding(response: Response, model: string, provider: string, dimensions: number): Promise<EmbeddingResult> {
  if (!response.ok) throw new Error("Embedding model " + model + " returned HTTP " + response.status + ": " + (await response.text()).slice(0, 250));
  const payload = await response.json() as any;
  const vector = payload.data?.[0]?.embedding ?? payload.embedding ?? payload.result?.data?.[0] ?? payload.result?.embedding ?? payload.embeddings?.[0]?.values ?? payload.embedding?.values ?? payload.result?.values;
  if (!Array.isArray(vector) || vector.length !== dimensions || vector.some((value: unknown) => typeof value !== "number" || !Number.isFinite(value))) {
    throw new Error("Embedding model " + model + " returned an invalid vector. Expected " + dimensions + " dimensions.");
  }
  return { vector, model, provider };
}

async function requestLegacyEmbedding(text: string, model: string, dimensions: number, baseUrl: string, apiKey: string): Promise<EmbeddingResult> {
  const response = await fetch(baseUrl + "/embeddings", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify({ model, input: text, dimensions }), signal: AbortSignal.timeout(30000),
  });
  return parseEmbedding(response, model, "openai-compatible", dimensions);
}

async function requestRoutedEmbedding(text: string, candidate: RouteCandidate, dimensions: number): Promise<EmbeddingResult> {
  const { provider, apiKey, model, metadata } = candidate;
  let url = "", headers: Record<string, string> = { "Content-Type": "application/json", Authorization: "Bearer " + apiKey };
  let body: unknown = { model, input: text, dimensions };
  if (provider === "gemini") {
    url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":embedContent?key=" + encodeURIComponent(apiKey);
    headers = { "Content-Type": "application/json" };
    body = { model: "models/" + model, content: { parts: [{ text }] }, outputDimensionality: dimensions };
  } else if (provider === "cloudflare") {
    const accountId = typeof metadata.accountId === "string" ? metadata.accountId : "";
    if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("Cloudflare Account ID is missing.");
    url = "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/ai/run/" + model.split("/").map(encodeURIComponent).join("/");
    body = { text };
  } else {
    const base = provider === "openrouter" ? "https://openrouter.ai/api/v1"
      : provider === "groq" ? "https://api.groq.com/openai/v1"
      : validateProviderBaseUrl(metadata.baseUrl);
    url = base + "/embeddings";
  }
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(45000) });
  return parseEmbedding(response, model, provider, dimensions);
}

export async function createEmbedding(text: string, preferredModel?: string, userId?: string): Promise<EmbeddingResult> {
  if (!text.trim()) throw new Error("Embedding input cannot be empty.");
  const config = embeddingConfig();
  validateDimensions(config.dimensions);
  if (userId) {
    const candidates = await getCapabilityConfig(userId, "embeddings");
    if (candidates !== null) {
      if (!candidates.length) throw new Error("Your saved embeddings route has no available credentials.");
      const failures: string[] = [];
      const ordered = preferredModel ? candidates.filter(item => item.model === preferredModel) : candidates;
      if (!ordered.length) throw new Error("The requested embedding model is not part of this user's configured route.");
      for (const candidate of ordered) {
        try { return await requestRoutedEmbedding(text, candidate, config.dimensions); }
        catch (error) { failures.push(candidate.provider + "/" + candidate.model + ": " + (error instanceof Error ? error.message : "request failed")); }
      }
      throw new Error("Every configured embedding route failed. " + failures.join(" | "));
    }
  }

  if (config.provider === "mock") {
    if (process.env.NODE_ENV === "production" && process.env.ALLOW_MOCK_EMBEDDINGS !== "true") throw new Error("Mock embeddings are disabled in production.");
    return { vector: mockVector(text, config.dimensions), model: "deterministic-test-only", provider: "mock" };
  }

  if (!config.baseUrl || !process.env.EMBEDDING_API_KEY) throw new Error("Embedding provider is not configured. Save an embeddings route under AI providers or configure the legacy embedding endpoint.");
  const models = preferredModel ? [preferredModel] : config.models, failures: string[] = [];
  for (const model of models) {
    try { return await requestLegacyEmbedding(text, model, config.dimensions, config.baseUrl, process.env.EMBEDDING_API_KEY); }
    catch (error) { failures.push(error instanceof Error ? error.message : "Unknown embedding error"); }
  }
  throw new Error("No configured embedding model succeeded: " + failures.join(" | "));
}

export function vectorLiteral(vector: number[]) {
  return "[" + vector.map(value => Number(value).toFixed(8)).join(",") + "]";
}
