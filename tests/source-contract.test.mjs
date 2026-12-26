import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFile(resolve(root, path), "utf8");

test("migration source set is ordered, unique, and includes the two forward corrections", async () => {
  const names = (await readdir(resolve(root, "supabase/migrations")))
    .filter((name) => /^\d{14}_.+\.sql$/.test(name))
    .sort();

  assert.equal(names.length, 15, "expected 13 recovered applied migrations plus 2 forward migrations");
  assert.equal(new Set(names.map((name) => name.slice(0, 14))).size, names.length);
  assert.match(names[13], /^20261213000000_forward_fix_reservations_folders_approvals\.sql$/);
  assert.match(names[14], /^20261213000100_memory_chunk_sync_service_grants\.sql$/);
});

test("the forward reservation migration fixes pending outcomes without rewriting history", async () => {
  const sql = await read("supabase/migrations/20261213000000_forward_fix_reservations_folders_approvals.sql");
  assert.match(sql, /outcome in \('pending',\s*'success',\s*'provider_error',\s*'quota_denied'\)/i);
  assert.match(sql, /unique nulls not distinct\s*\(user_id, parent_id, name\)/i);
  assert.match(sql, /agent_approvals_one_pending_per_target_idx/i);
  assert.match(sql, /add column if not exists client_id text/i);
});

test("the memory chunk forward migration synchronizes derived chunks and grants server access", async () => {
  const sql = await read("supabase/migrations/20261213000100_memory_chunk_sync_service_grants.sql");
  assert.match(sql, /create or replace function public\.memory_sync_chunks/i);
  assert.match(sql, /create trigger memory_items_sync_chunks/i);
  assert.match(sql, /after insert or update of content on public\.memory_items/i);
  assert.match(sql, /grant all on public\.memory_items,public\.memory_chunks,public\.memory_links,public\.memory_events to service_role/i);
});

test("Jarvis note retrieval is scoped to the caller and excludes archived notes", async () => {
  const source = await read("lib/ai/vault-retrieval.ts");
  assert.match(source, /\.eq\("user_id",\s*userId\)/);
  assert.match(source, /\.eq\("is_archived",\s*false\)/);
  assert.match(source, /\.textSearch\("search_vector"/);
  assert.match(source, /\.or\(filters\.join\(","\)\)/);
});

test("Jarvis retrieval uses approved memory search and rejects mock vectors in production recall", async () => {
  const source = await read("lib/ai/vault-retrieval.ts");
  assert.match(source, /rpc\("search_memory_items"/);
  assert.match(source, /\.eq\("status",\s*"active"\)/);
  assert.match(source, /rpc\("search_memory_semantic"/);
  assert.match(source, /embedding\.provider === "mock"/);
});

test("chat and indexing API routes authenticate before operating on user data", async () => {
  const chat = await read("app/api/ai/chat/route.ts");
  const embed = await read("app/api/memory/embed-pending/route.ts");
  const document = await read("app/api/ingest/document/route.ts");

  assert.match(chat, /authenticateVaultRequest\(request\)/);
  assert.match(embed, /authenticateVaultRequest\(request\)/);
  assert.match(document, /authorization\.match\(\/\^Bearer/);
});

test("chat response exposes retrieval provenance and bounded failure information", async () => {
  const chat = await read("app/api/ai/chat/route.ts");
  assert.match(chat, /retrieval:\s*\{/);
  assert.match(chat, /matchMethods/);
  assert.match(chat, /pendingReviewCount/);
  assert.match(chat, /success:\s*false/);
});

test("provider credentials are encrypted server-side using authenticated encryption", async () => {
  const source = await read("lib/ai/provider-vault.ts");
  assert.match(source, /aes-256-gcm/i);
  assert.match(source, /encrypted_secret/i);
});
