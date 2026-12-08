import "server-only";

export type EmbeddingResult = { vector: number[]; model: string; provider: string };

function mockVector(text: string, dimensions: number): number[] {
  // Deterministic test-only vector. Never use for production semantic retrieval.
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
  const model = process.env.EMBEDDING_MODEL || "Qwen/Qwen3-Embedding-0.6B";
  const dimensions = Number(process.env.EMBEDDING_DIMENSIONS || 1024);
  const baseUrl = process.env.EMBEDDING_API_BASE_URL?.replace(/\/$/, "");
  const apiKey = process.env.EMBEDDING_API_KEY;
  return { provider, model, dimensions, baseUrl, configured: provider === "mock" || Boolean(baseUrl && apiKey) };
}

export async function createEmbedding(text: string): Promise<EmbeddingResult> {
  const config = embeddingConfig();
  if (!text.trim()) throw new Error("Embedding input cannot be empty.");
  if (!Number.isInteger(config.dimensions) || config.dimensions < 8 || config.dimensions > 4096) {
    throw new Error("EMBEDDING_DIMENSIONS must be an integer between 8 and 4096.");
  }
  if (config.provider === "mock") {
    if (process.env.NODE_ENV === "production" && process.env.ALLOW_MOCK_EMBEDDINGS !== "true") {
      throw new Error("Mock embeddings are disabled in production.");
    }
    return { vector: mockVector(text, config.dimensions), model: "deterministic-test-only", provider: "mock" };
  }
  if (!config.baseUrl || !process.env.EMBEDDING_API_KEY) {
    throw new Error("Embedding provider is not configured. Add EMBEDDING_API_BASE_URL and EMBEDDING_API_KEY later.");
  }
  const response = await fetch(config.baseUrl + "/embeddings", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.env.EMBEDDING_API_KEY },
    body: JSON.stringify({ model: config.model, input: text, dimensions: config.dimensions }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error("Embedding provider returned HTTP " + response.status + ".");
  const payload = await response.json() as { data?: Array<{ embedding?: number[] }>; embedding?: number[]; error?: { message?: string } };
  const vector = payload.data?.[0]?.embedding ?? payload.embedding;
  if (!Array.isArray(vector) || vector.length !== config.dimensions || vector.some(v => !Number.isFinite(v))) {
    throw new Error("Embedding response has an invalid vector or dimension. Expected " + config.dimensions + ".");
  }
  return { vector, model: config.model, provider: "openai-compatible" };
}

export function vectorLiteral(vector: number[]) {
  return "[" + vector.map(value => Number(value).toFixed(8)).join(",") + "]";
}
