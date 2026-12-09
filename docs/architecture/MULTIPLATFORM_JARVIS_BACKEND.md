# Multi-platform Jarvis + Obsidian't Vault backend

Status: design baseline for `feat/multiplatform-platform-backend`.
Audience: web, Android, desktop clients and external authorized agents.

## Product invariant

Web, Android and desktop are equal first-party clients of one platform. No business capability is owned by a UI. Every capability is exposed through a versioned server API or a documented client capability adapter. All clients share the same user identity, vault data, memory, provider routes, credential grants, conversations, tasks, approvals and audit history.

A client may be unable to execute an operation that requires a resource physically attached to another offline device (for example, reading a file that exists only on that PC). It must still be able to create, inspect, approve, cancel and monitor that operation. This is a resource-availability constraint, not a feature-tier restriction.

## Existing foundation and integration constraints

The production baseline is the current `main` branch. It already has Supabase Auth/Postgres/RLS/Storage, notes/folders, private agent credentials and approvals, audit activity, and a remote authenticated MCP endpoint. Separate open feature branches contain the memory engine, semantic memory/provider work, and provider credential proxy/sharing. Those branches are not assumed to be production-ready or merged.

Before schema implementation, reconcile the existing migrations and branch diffs. Reuse the existing `memory_items`, `memory_chunks`, `memory_links`, `memory_events`, `ai_provider_credentials`, `ai_model_routes`, sharing/grant/usage tables and MCP identity/scope helpers where present. Do not create parallel versions of those domains. Do not modify or reset existing user data, migration history, RLS, or production configuration as part of this design pass.

## Logical architecture

1. **Clients**: Next.js web, Flutter Android, Tauri desktop. They render the same platform capabilities; presentation may adapt to screen size and OS.
2. **API boundary**: versioned REST endpoints under `/api/v1`, SSE for long-running run output, Supabase Realtime for authorized cross-client change notifications, and MCP as an adapter over the same domain services.
3. **Application/domain services**: authentication context, capability registry, conversations, memory, vault content, provider routing, tool execution, task orchestration, approvals, files, notifications and audit.
4. **Persistence**: existing Supabase Postgres, RLS, Storage and pgvector. New tables are additive only after schema/migration reconciliation.
5. **Device adapters**: optional, permission-scoped local executors for camera, local files, desktop apps, OS notifications and other hardware/OS capabilities. They are not alternate backends and are never required for cloud-native Vault/Jarvis features.

## API conventions

- Prefix: `/api/v1`; JSON request/response envelopes; ISO-8601 UTC timestamps; UUID identifiers.
- Authentication: Supabase user access token for all first-party clients. Verify JWT/user server-side; never trust a client-supplied user ID. Use refresh tokens only through the supported Supabase Auth SDK/storage mechanism. Agent/MCP credentials remain separate, scoped, revocable credentials.
- Authorization: derive owner from verified identity; enforce ownership and capability checks in domain services and RLS. Never use user-editable metadata for authorization.
- Errors: stable `{ error: { code, message, requestId, details? } }`; never leak provider secrets, SQL details or stack traces.
- Pagination: opaque cursor; bounded page sizes.
- Idempotency: accept `Idempotency-Key` for message creation, task creation, uploads and other retryable mutations.
- Streaming: SSE events include `run.started`, `message.delta`, `tool.started`, `tool.completed`, `approval.required`, `run.completed`, `run.failed`. A client can reconnect using a run/event cursor.
- Realtime: use Postgres changes/Broadcast only as notifications; clients fetch authoritative records through the API. Never use Realtime payloads as authorization.
- API schema: publish OpenAPI and generate typed clients; MCP tools call the same application services, not duplicate business logic.

## First-party API surface

### Platform and devices
- `GET /api/v1/bootstrap`: current user profile, enabled platform capabilities, feature/API version, model-route summary, sync cursor and pending approvals.
- `GET|POST /api/v1/devices`: list/register this user's devices.
- `GET|PATCH|DELETE /api/v1/devices/{deviceId}`: inspect, update metadata/capabilities, or revoke a device. Revocation invalidates device registration and local-execution authorization; it does not revoke the user's other devices.
- `POST /api/v1/devices/{deviceId}/heartbeat`: update presence and capability availability.
- `GET /api/v1/capabilities`: canonical capability catalogue, permissions, execution location (cloud/device), and availability requirements.

### Conversations and Jarvis runs
- `GET|POST /api/v1/conversations`
- `GET|PATCH|DELETE /api/v1/conversations/{conversationId}`
- `GET|POST /api/v1/conversations/{conversationId}/messages`
- `POST /api/v1/runs`: start a Jarvis run with conversation, input, attachments, requested tools and optional target device.
- `GET /api/v1/runs/{runId}`: status and output.
- `GET /api/v1/runs/{runId}/events`: SSE stream / resumable event feed.
- `POST /api/v1/runs/{runId}/cancel`

### Vault, memory and files
- Existing notes/folders APIs remain the canonical content operations and are normalized under v1 over time.
- `GET|POST /api/v1/memories`, `GET|PATCH /api/v1/memories/{memoryId}`, `POST /api/v1/memories/search`, `POST /api/v1/memories/{memoryId}/review`.
- `POST /api/v1/files` and `GET /api/v1/files/{fileId}`; all clients can upload and manage files, with ingestion handled server-side where possible.
- Conversation capture and document ingestion use the same memory ingestion/classification pipeline regardless of originating client.

### Providers, tools, approvals and automation
- Provider credentials, model routes, fallbacks and proxy-sharing are user-scoped and accessed through the existing provider-vault domain.
- `GET /api/v1/tools`, `GET /api/v1/tools/{toolId}`, `POST /api/v1/tool-invocations`.
- `GET|POST /api/v1/approvals`, `POST /api/v1/approvals/{approvalId}/decision`.
- `GET|POST /api/v1/tasks`, `GET|PATCH /api/v1/tasks/{taskId}`, `POST /api/v1/tasks/{taskId}/cancel`.
- `GET /api/v1/sync?cursor=...`: changes relevant to the authenticated user across clients.

Endpoint names are the proposed contract, not a claim that every endpoint already exists. Implementation will be staged behind tests and will preserve compatible legacy routes while clients migrate.

## Device capability model

Capabilities are registered from a server-owned allow-list, not arbitrary client-provided permission strings. Examples: `camera.capture`, `files.read_selected`, `desktop.app_control`, `os.notification`, `audio.record`, `audio.playback`.

A device reports supported capabilities and current availability. The user grants scopes to a device. A local operation is represented as a normal Jarvis task with:
- owner, target device, capability and validated input schema;
- required permission and approval policy;
- queued/running/succeeded/failed/cancelled/needs_device state;
- expiry, idempotency key, audit events and bounded output;
- explicit user approval for sensitive operations.

No client may silently claim a device capability it does not implement. No cloud request gets arbitrary shell/file-system access. A disconnected device produces `needs_device`; other clients can manage the task but cannot impersonate that device.

## Proposed additive data model (subject to migration reconciliation)

- `user_devices`: owner, stable device UUID, client kind (web/android/desktop), display name, app/platform versions, last_seen_at, revoked_at, safe metadata.
- `device_capabilities`: device, allow-listed capability key, availability, last_seen_at, schema version.
- `jarvis_conversations` and `jarvis_messages`: canonical cross-client conversation history, if not already supplied by the memory/provider branch.
- `jarvis_runs` and `jarvis_run_events`: execution state, resumable event sequence, output references and errors safe for clients.
- `jarvis_tasks`: cloud/device task state, target device, capability, approval and idempotency metadata.
- `user_sync_cursors` or per-user event sequence: durable change-feed position where Realtime alone is insufficient.

Every user-owned table must enable RLS, have explicit owner policies, appropriate grants, indexes and FK indexes. Device identifiers are not authentication. Push tokens and local-agent credentials must be treated as secrets and never returned in ordinary device listings. Avoid SECURITY DEFINER unless a reviewed, narrowly-scoped function genuinely requires it.

## Security and privacy requirements

- Server derives `user_id` from verified Supabase identity; clients cannot select another owner.
- No service-role key, provider API key, encryption key, refresh token or local-agent secret is shipped to a client or logged.
- Per-device revocation and per-capability grants are mandatory.
- Sensitive operations require configurable approval and are audited.
- Provider credential sharing continues through server-side proxy access; raw keys are never exposed to grantees.
- Rate limits, payload/file-size limits, retention policies and abuse controls apply at the API boundary.
- Uploaded documents are private by default; extraction/classification must preserve provenance and review requirements.
- Client event streams are user-scoped and reconnectable; they must not disclose another user's event IDs or payloads.

## Delivery and verification gates

1. Inventory all open PRs/branches and migrations; compare each to current main and identify overlap/conflicts.
2. Publish the API contract and data model; obtain a clean additive migration plan.
3. Implement the shared API/domain-service foundation on a feature branch.
4. Add contract, authorization, RLS, idempotency, cross-client sync, streaming, and device-revocation tests.
5. Verify schema and Supabase advisors; run lint, TypeScript and production build.
6. Deploy Preview only; run authenticated smoke tests for web/mobile/desktop client profiles and verify no production data or settings changed.
7. Open a draft PR with test evidence. Do not merge or promote production without explicit approval.

## Acceptance criteria

- The same user can authenticate from all three clients and sees the same notes, memories, provider routes, conversations, approvals and tasks.
- A mutation from one client appears in the other clients through sync and authoritative fetch.
- No platform has a deliberately reduced feature set.
- Client-local capabilities are clearly marked available/unavailable; any client can manage the associated task.
- Device revocation blocks subsequent device-agent operations without locking out the user's other clients.
- Cross-user access tests fail closed.
- Retried mutations do not create duplicate messages/tasks.
- Streaming can resume after temporary disconnect.
