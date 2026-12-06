# JARVIS Memory Engine

An additional authenticated MCP endpoint at `/api/memory/mcp` reuses the vault's existing agent authentication and owner identity. Configure a client with the same credential and this endpoint.

## Data model
- `memory_items`: personal, knowledge, project, episodic and operational memories with confidence, provenance, temporal validity and lifecycle status.
- `memory_chunks`: text chunks with PostgreSQL full-text indexes, ready for a future embedding provider.
- `memory_links`: typed relationships including supports, contradicts, supersedes and derived_from.
- `memory_events`: database-triggered lifecycle history.

Vault Markdown remains the canonical human-readable source. Memory records can point to a note with `source_note_id`. Agent-created records are always saved as drafts. Review and approve them in the new `/memory` owner dashboard; agents cannot promote their own draft records. No vault notes are automatically copied.

## MCP tools
`memory_search`, `memory_get`, `memory_save`, `memory_update`, `memory_link`, `memory_timeline`, `memory_context`, `memory_archive`. Owners review drafts and approve them in `/memory`. All use existing `vault:read` / `vault:write` scopes and owner filtering. No permanent-delete tool is exposed; archive is reversible.

## Search
Initial retrieval uses PostgreSQL full-text ranking across titles, memory content and chunks. This works without an external API key. Semantic vectors are deferred until a multilingual embedding model and its dimensions are deliberately selected.

## Apply
Apply `supabase/migrations/20261206003048_create_memory_engine.sql` to the existing Supabase project. This is additive and preserves notes, folders, agent credentials and storage. It does not alter the existing agent migration history.
