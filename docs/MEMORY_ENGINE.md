# JARVIS Memory Engine

## Data model
- `memory_items`: personal, knowledge, project, episodic and operational memories with confidence, provenance, temporal validity and lifecycle status.
- `memory_chunks`: derived text chunks, full-text index and optional 1024-dimensional vector embeddings.
- `memory_links`: typed relationships including supports, contradicts, supersedes and derived_from.
- `memory_events`: database-triggered lifecycle history.

Vault Markdown remains the canonical human-readable source. Memory records may reference a source note. Agent-created memories are drafts by default and require owner approval in `/memory`. No existing notes are automatically copied.

## Search
The engine supports PostgreSQL full-text search without model credentials and vector similarity search when the configured embedding provider is available. Vector storage uses `extensions.vector(1024)` and cosine distance. Default embedding model: Qwen3-Embedding-0.6B. Keep the model/dimension stable; changing models requires re-embedding all chunks.

## MCP tools
Memory MCP: `memory_search`, `memory_get`, `memory_save`, `memory_update`, `memory_link`, `memory_timeline`, `memory_context`, `memory_archive`.

AI MCP: `ai_provider_status`, `embedding_pipeline_test`, `memory_ingest_text`, `memory_embed_pending`, `memory_semantic_search`.

## Document ingestion
The current ingestion primitive accepts extracted text. Binary PDF/Office extraction, private file ingestion UI, OCR and automatic conversation capture are not yet implemented.

## Database
The memory schema and vector search are additive. They do not alter vault notes, folders, credentials or storage objects.
