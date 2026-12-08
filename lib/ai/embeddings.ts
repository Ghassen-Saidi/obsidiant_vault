import "server-only";

export type EmbeddingResult = { vector: number[]; model: string; provider: string };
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
  const dimensions = Number(process.env.EMBEDDING_DIMENSIONS || 1024);
  const baseUrl = process.env.EMBEDDING_API_BASE_URL?.replace(/\/$/, "");
  const apiKey = process.env.EMBEDDING_API_KEY;
  const candidates = (process.env.EMBEDDING_AUTO_MODELS || DEFAULT_MODELS.join(","))
    .split(",").map(value => value.trim()).filter(Boolean);
  const models = configuredModel.toLowerCase() === "auto" ? candidates : [configuredModel];
  return { provider, model: models[0] || DEFAULT_MODEL, models: models.length ? models : [DEFAULT_MODEL], dimensions, baseUrl, configured: provider === "mock" || Boolean(baseUrl && apiKey) };
}

async function requestEmbedding(text: string, model: string, dimensions: number, baseUrl: string, apiKey: string): Promise<EmbeddingResult> {
  const response = await fetch(baseUrl + "/embeddings", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify({ model, input: text, dimensions }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error("Embedding model " + model + " returned HTTP " + response.status + ".");
  const payload = await response.json() as { data?: Array<{ embedding?: number[] }>; embedding?: number[] };
  const vector = payload.data?.[0]?.embedding ?? payload.embedding;
  if (!Array.isArray(vector) || vector.length !== dimensions || vector.some(v => !Number.isFinite(v))) {
    throw new Error("Embedding model " + model + " returned an invalid vector. Expected " + dimensions + " dimensions.");
  }
  return { vector, model, provider: "openai-compatible" };
}

export async function createEmbedding(text: string, preferredModel?: string): Promise<EmbeddingResult> {
  const config = embeddingConfig();
  if (!text.trim()) throw new Error("Embedding input cannot be empty.");
  if (!Number.isInteger(config.dimensions) || config.dimensions < 8 || config.dimensions > 4096) {
    throw new Error("EMBEDDING_DIMENSIONS must be an integer between 8 and 4096.");
  }
  if (config.provider === "mock") {
    if (process.env.NODE_ENV === "production" && process.env.ALLOW_MOCK_EMBEDDINGS !== "true") throw new Error("Mock embeddings are disabled in production.");
    return { vector: mockVector(text, config.dimensions), model: "deterministic-test-only", provider: "mock" };
  }
  if (!config.baseUrl || !process.env.EMBEDDING_API_KEY) throw new Error("Embedding provider is not configured. Add EMBEDDING_API_BASE_URL and EMBEDDING_API_KEY later.");
  const models = preferredModel ? [preferredModel] : config.models;
  const failures: string[] = [];
  for (const model of models) {
    try { return await requestEmbedding(text, model, config.dimensions, config.baseUrl, process.env.EMBEDDING_API_KEY); }
    catch (error) { failures.push(error instanceof Error ? error.message : "Unknown embedding error"); }
  }
  throw new Error("No configured embedding model succeeded: " + failures.join(" | "));
}

export function vectorLiteral(vector: number[]) {
  return "[" + vector.map(value => Number(value).toFixed(8)).join(",") + "]";
}
