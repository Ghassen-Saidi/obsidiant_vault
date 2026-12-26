import assert from "node:assert/strict";

const baseUrl = (process.env.JARVIS_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const timeoutMs = 15_000;

async function request(path, init = {}, timeout = timeoutMs) {
  const response = await fetch(baseUrl + path, {
    ...init,
    signal: AbortSignal.timeout(timeout),
    headers: { accept: "application/json", ...(init.headers || {}) },
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(path + " returned non-JSON content (HTTP " + response.status + ").");
  }
  return { response, body };
}

const health = await request("/api/health");
assert.equal(health.response.status, 200, "health endpoint must return HTTP 200");
assert.equal(health.body.status, "ok");
assert.equal(health.body.service, "obsidiant-vault");
assert.equal(typeof health.body.capabilities, "object");
console.log("PASS health endpoint");

const protectedRequests = [
  {
    path: "/api/ai/chat",
    init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "smoke test" }) },
  },
  {
    path: "/api/memory/embed-pending",
    init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ memoryId: "00000000-0000-4000-8000-000000000000" }) },
  },
  {
    path: "/api/ingest/document",
    init: { method: "POST" },
  },
];

for (const item of protectedRequests) {
  const result = await request(item.path, item.init);
  assert.equal(result.response.status, 401, item.path + " must reject unauthenticated requests");
  console.log("PASS auth boundary " + item.path);
}

// Optional owner-authenticated round-trip. Supply a short-lived session access token
// only in the local shell; never put it in the repository or print it in test output.
if (process.env.JARVIS_E2E_BEARER_TOKEN && process.env.JARVIS_E2E_QUERY) {
  const result = await request("/api/ai/chat", {
    method: "POST",
    headers: {
      authorization: "Bearer " + process.env.JARVIS_E2E_BEARER_TOKEN,
      "content-type": "application/json",
    },
    body: JSON.stringify({ message: process.env.JARVIS_E2E_QUERY }),
  }, 90_000);

  assert.equal(result.response.status, 200, "authenticated chat should return HTTP 200");
  assert.equal(result.body.success, true, "authenticated chat should finish successfully");
  assert.equal(typeof result.body.answer, "string");
  assert.ok(result.body.answer.trim().length > 0, "chat answer must not be empty");

  const sources = result.body.retrieval?.sources || [];
  const expectedSourceId = process.env.JARVIS_E2E_EXPECT_SOURCE_ID;
  if (expectedSourceId) {
    assert.ok(sources.some((source) => source.id === expectedSourceId), "expected Vault source was not recalled");
  }

  console.log("PASS authenticated Jarvis chat", JSON.stringify({
    provider: result.body.provider ?? null,
    model: result.body.model ?? null,
    recalledNotes: result.body.recalledNotes ?? 0,
    recalledMemories: result.body.recalledMemories ?? 0,
    semanticModelsSearched: result.body.retrieval?.semanticModelsSearched?.length ?? 0,
  }));
} else {
  console.log("SKIP authenticated chat round-trip (JARVIS_E2E_BEARER_TOKEN and JARVIS_E2E_QUERY were not supplied)");
}
