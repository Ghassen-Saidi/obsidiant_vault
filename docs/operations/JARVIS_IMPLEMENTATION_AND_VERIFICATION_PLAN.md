# Jarvis remaining implementation and verification plan

**Baseline audited:** 2026-12-26  
**Code baseline:** `production/cloudflare-account-id` at `6081e2993b427f655b38ee7eece7f423bd619d1d`  
**Production deployment:** READY at the same commit  
**Database:** `obsidian-web` (`nutknyokjxcporaeccrn`), PostgreSQL 17.12, ACTIVE_HEALTHY

## Operating rules

1. Work on a feature branch and deploy previews first. Do not merge or deploy to production until the gate for the relevant workstream passes.
2. Keep historical migrations immutable. Apply schema corrections only as new forward migrations.
3. Do not create a Supabase development branch for this work. Use a disposable local Supabase stack or an explicitly isolated test database for migration replay.
4. Never print, export, or log API keys, session tokens, encryption keys, document content, or private memory content in test output.
5. Do not enable scheduled backups until an isolated restore drill, including encryption-key recovery, passes.
6. Treat provider credential `last_test_status` as a recorded result, not proof that every live application route works end to end.

## Verified starting point

- The production source branch has 15 migration files; the live Supabase migration ledger has 13 applied versions.
- The two later files are forward-only corrections:
  - `20261213000000_forward_fix_reservations_folders_approvals.sql` permits `pending` credential-usage reservations, fixes root-folder name uniqueness, expires old approvals, deduplicates pending approvals, and adds OAuth client attribution.
  - `20261213000100_memory_chunk_sync_service_grants.sql` reconciles the memory chunk trigger and grants the server role access to memory tables/search.
- The live database already has the memory chunk synchronization function and trigger, but its credential-usage CHECK constraint still rejects `pending`, and root-folder uniqueness still treats NULL parents as distinct.
- PostgreSQL `vector` 0.8.2 is installed.
- Provider metadata currently records 32 enabled credentials: Cloudflare 8, Gemini 7, Groq 8, and OpenRouter 9. All 32 records have `last_test_status='success'`. This confirms the stored test status only; it is not a new live request from the application.
- One saved route exists for each capability: reasoning, classification, embeddings, speech-to-text, and text-to-speech.
- Provider credential/sharing tables have RLS enabled and no direct `anon` or `authenticated` SELECT privilege; `service_role` has SELECT. Do not add client policies to these tables without a reviewed change to the server-only security model.
- Note recall is PostgreSQL full-text plus keyword fallback. Semantic recall is implemented for approved memories; semantic note retrieval is not yet implemented.
- PDF/DOCX/TXT/Markdown/CSV ingestion exists. Scanned-PDF OCR is not enabled. Conversation ingestion is explicit/manual rather than automatic.
- The baseline repository has no automated test script or checked-in Actions workflow. This branch adds source-contract tests, a production-server smoke check, and CI for build/HTTP boundaries. The initial full-repository ESLint run exposed 78 pre-existing errors across untouched application files; CI therefore lints the new verification scripts while the legacy application lint backlog is tracked separately.
- No native Android/desktop client is present in the deployed web repository. The device-registry migration remains feature work.
- The application build/deployment status does not certify authenticated retrieval, real model requests, audio, or restore behavior.

## Workstreams and acceptance gates

### 0. Verification foundation — in progress on this branch

**Implementation**
- Add repeatable contract tests for retrieval scope, approval filtering, provider-key encryption, API authentication, and forward migration intent.
- Add a production-build HTTP smoke test for the health route and unauthenticated API rejection.
- Run lint, tests, and a production build on every feature push and pull request.

**Tests**
- `npm ci`
- `npm run lint:verification` (scoped to the new test/smoke scripts)
- `npm run lint` (full-repository lint currently fails on 78 pre-existing findings in untouched application files; do not count this as passed)
- `npm test`
- `npm run build`
- Start the built application and run `npm run test:e2e`.
- Confirm all protected routes return HTTP 401 without a bearer token.

**Gate**
- CI green and a Vercel preview reports READY. These tests verify source contracts, build integrity, health response, and unauthenticated boundaries; they do not claim authenticated provider/retrieval verification. The full-repository lint debt remains an explicit follow-up.

### 1. Database migration reconciliation and reservation correctness

**Implementation**
- Reconcile the two forward-only migration files with live schema/function definitions and the 13-entry production migration ledger.
- Preserve the 13 historical applied migrations byte-for-byte.
- Apply the reservation/folder/approval correction only after an isolated replay and data-impact review.
- Reconcile the chunk-sync/service grants migration as a ledger/history action without changing the already-correct live trigger body or widening end-user privileges.

**Tests**
- Replay all migrations from an empty disposable Supabase stack.
- Compare application tables, constraints, indexes, policies, grants, functions, triggers, and Storage buckets against the reviewed live baseline.
- Insert a synthetic usage reservation with outcome `pending`, then finalize it to `success` and `provider_error`.
- Confirm an unauthorized grant cannot reserve usage and that request/token quotas still reject over-limit reservations.
- Create duplicate root-folder fixtures and confirm the migration resolves collisions deterministically; afterward, inserting a duplicate root folder must fail.
- Confirm expired approvals stop blocking a new request and that only one pending approval per user/action/target is permitted.
- Update a test memory and confirm its chunks are replaced, correctly ordered, and owned by the same user.
- Verify service-role grants and confirm `anon`/`authenticated` still cannot directly read provider secrets or usage records.
- Run the Supabase security, performance, and health issue checks after migration.

**Gate**
- Disposable replay, behavioral SQL tests, schema diff, and security review pass. Then make a live backup and restore check before a separately reviewed production migration. No production DDL is part of this branch.

### 2. Provider route and fallback integration

**Implementation**
- Exercise each configured route from the application runtime: reasoning, classification, embeddings, speech-to-text, and text-to-speech.
- Verify provider-specific request/response adapters, timeout handling, quota reservation/finalization, same-provider key rotation, and cross-provider fallbacks.
- Keep model/capability compatibility explicit. Do not assume every provider/model implements all audio, embedding, or reasoning APIs.

**Tests**
- One harmless, non-sensitive request for every configured capability.
- Per provider: invalid key, provider 4xx, provider 5xx, rate limit, timeout, and malformed response.
- Force the primary key/model to fail and assert the next eligible fallback runs exactly once.
- Confirm quota reservations move from `pending` to a terminal outcome and do not remain stranded.
- Confirm no secrets appear in API responses, traces, or error messages.

**Gate**
- A run report for every capability and provider/model combination, with a successful primary route and at least one verified fallback per capability. Current database test-status rows are not a substitute for this gate.

### 3. Vault retrieval and chat reliability

**Implementation**
- Verify actual note and approved-memory recall through the authenticated chat endpoint.
- Add semantic note indexing only after choosing a note-embedding schema, model versioning, backfill policy, and rollback strategy.
- Add request deadlines/cancellation and ensure the UI always leaves the sending state on success, provider error, retrieval error, timeout, or client cancellation.

**Tests**
- Seed private test notes/memories for two users. Verify user A never receives user B's sources.
- Search exact title, body term, tag, French, Arabic, and Tunisian Arabic examples.
- Verify archived notes and draft memories are excluded from ordinary recall.
- Verify approved memories are returned with their source ID, source type, match method, and model provenance.
- Force embeddings unavailable and confirm keyword fallback returns a bounded response with a warning.
- Force slow/failing providers and confirm a bounded HTTP response and a cleared UI sending state.
- Include one query whose expected source ID is known and assert the returned retrieval metadata contains it.

**Gate**
- Authenticated end-to-end chat finds the expected private source, excludes forbidden records, returns a completed answer, and remains responsive under provider failure.

### 4. Memory ingestion, embedding, and classification quality

**Implementation**
- Complete idempotent chunk creation and embedding backfill for every active approved memory.
- Enforce model identifier and 1024-dimension compatibility for stored vectors.
- Improve and document multilingual sensitive-data classification without treating heuristics as a perfect detector.

**Tests**
- Upload TXT, Markdown, CSV, DOCX, and text-based PDF; verify private object storage and a reviewable memory.
- Confirm scanned PDFs fail with the current explicit OCR-not-enabled response until an OCR workstream is implemented.
- Verify chunk synchronization for insert/update, empty content, long content, and deletion.
- Verify real provider embeddings are finite, exactly 1024 dimensions, tagged with the selected model, and searchable; mock vectors must never enter production semantic recall.
- Use synthetic English/French/Arabic/Tunisian Arabic and mixed-language samples, including sensitive cases, and verify uncertain/sensitive items stay in owner review.
- Confirm owner approval activates eligible memory and archive/reject operations remove it from ordinary recall.

**Gate**
- Every supported document type passes its extraction and review lifecycle; all active chunks are indexed with real model provenance; classification tests pass the reviewed safety threshold.

### 5. Audio and multilingual voice

**Implementation**
- Verify the configured STT/TTS adapters with the real selected providers. Add dedicated provider adapters where request schemas differ.
- Preserve the current distinction between uploaded audio transcription and low-latency streaming/realtime audio; realtime is not assumed to exist just because a provider has an audio API.

**Tests**
- Short/long recordings for English, French, Modern Standard Arabic, and Tunisian Arabic, including code-switching.
- Empty, unsupported, oversized, malformed, and interrupted audio inputs.
- TTS playback output, MIME type, duration/byte bounds, voice selection, and error cleanup.
- Check that transcripts become reviewable drafts and are not silently activated when approval rules require review.

**Gate**
- A provider/model/language compatibility matrix passes, and the user can recover from unsupported audio or provider failure without a stuck UI.

### 6. Conversation capture policy

**Implementation**
- Keep the existing explicit-capture behavior as the default.
- Add opt-in automatic capture only as a separate, visible user setting with exclusions, source provenance, retention, review, and revocation controls.

**Tests**
- Default-off behavior: no background conversation is ingested.
- Explicit capture preserves source and timestamp provenance.
- Opt-in capture obeys exclusions and approval policy; revocation stops subsequent capture.
- Sensitive content remains subject to the configured owner-review rule.

**Gate**
- Privacy tests prove no capture occurs without explicit opt-in.

### 7. Backup and disaster recovery

**Implementation**
- Use the separate encrypted-backup project as a foundation, then add live database export, Storage objects, Auth recovery documentation, integrity metadata, and key-recovery procedures.
- Keep the scheduled backup disabled until restore is repeatable.

**Tests**
- Perform a live export without exposing user data in CI logs.
- Restore database and Storage into an isolated Supabase project.
- Verify counts, RLS, functions, triggers, Storage object retrieval, Auth sign-in recovery assumptions, and application smoke tests.
- Test archive tampering, missing keys, wrong keys, and a documented key-rotation/escrow recovery exercise.

**Gate**
- A clean restore drill passes end to end. Only then enable a schedule and alert on failures.

### 8. Multiplatform device support

**Implementation**
- Design the pending device registry and device-capability model.
- Build Android and desktop clients against the same authenticated Vault, memory, provider, and ingestion APIs; keep web as the fallback.

**Tests**
- Device enrollment/revocation, session expiry, per-user data isolation, sync conflict handling, offline edits, attachments, and voice/file ingestion.
- Run the same acceptance suite against web and each client.

**Gate**
- No capability is available only in one client; the same owner data and access controls are enforced on all platforms.

## Current execution boundary

This branch is intended to establish CI and a verification plan before any risky production migration. The authenticated end-to-end chat test is opt-in and requires a short-lived bearer token and a query for a known test source. Do not commit that token or store it as a normal repository variable. The disposable database replay and the production restore drill are separate required gates, not tests that can be inferred from a green Vercel build.
