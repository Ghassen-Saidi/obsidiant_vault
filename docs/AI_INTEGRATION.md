# JARVIS AI integration

## Endpoints

- Existing vault MCP: `/api/mcp`
- Memory MCP: `/api/memory/mcp`
- AI/provider and memory pipeline MCP: `/api/ai/mcp`
- Basic health: `/api/health`

All MCP endpoints require an existing Obsidian't Vault agent credential or Supabase OAuth access token. Use the credential created in **AI Agents**. Never expose server secrets to a browser.

## Embeddings

The memory schema uses `extensions.vector(1024)`, the default output dimension for the planned Qwen3-Embedding-0.6B setup. The model and dimension are configurable, but changing either requires re-embedding all chunks. Keep the configured model stable until a migration/reindex is planned.

Set server-side environment variables:

- `EMBEDDING_PROVIDER=openai-compatible`
- `EMBEDDING_API_BASE_URL=https://<provider-endpoint>/v1`
- `EMBEDDING_API_KEY=<secret>`
- `EMBEDDING_MODEL=Qwen/Qwen3-Embedding-0.6B`
- `EMBEDDING_DIMENSIONS=1024`

The adapter accepts OpenAI-compatible `data[0].embedding` responses and a simple `embedding` response. Provider must support the configured model and dimensions. API keys are never returned by the status tool.

For local deterministic pipeline tests only, set `EMBEDDING_PROVIDER=mock`. Mock vectors are marked test-only and semantic search rejects them. Do not enable mock embeddings in production.

## MCP tools

The AI MCP endpoint provides:
- `ai_provider_status`: reports configured integrations without returning secrets.
- `embedding_pipeline_test`: tests the embedding endpoint and validates dimensions.
- `memory_ingest_text`: creates a draft memory; the database trigger creates chunks.
- `memory_embed_pending`: embeds pending chunks when credentials are configured.
- `memory_semantic_search`: retrieves approved active memories using vector similarity.

Agent-created memories remain drafts until the owner approves them in `/memory`.

## Document ingestion boundary

The current ingestion primitive accepts extracted text, not arbitrary binary uploads. This deliberately avoids storing unparsed PDFs or office documents as if they were searchable. PDF/DOCX extraction adapters and a private attachment ingestion UI remain follow-up work; they should preserve source filename, MIME type, hash and storage path as provenance.

## Reasoning and voice

Reasoning, STT and TTS credentials are not required for the memory engine. Their provider adapters will be configured when keys and final provider choices are supplied. Do not put API keys in source control or `NEXT_PUBLIC_*` variables.


## Reasoning and voice provider adapters

The authenticated AI MCP endpoint also exposes:
- `assistant_chat`: OpenAI-compatible `/chat/completions`.
- `assistant_transcribe_audio`: OpenAI-compatible `/audio/transcriptions`.
- `assistant_synthesize_speech`: OpenAI-compatible `/audio/speech`.

Configure server-side variables when provider keys are ready:
- Reasoning: `LLM_API_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`.
- STT: `STT_API_BASE_URL`, `STT_API_KEY`, `STT_MODEL`.
- TTS: `TTS_API_BASE_URL`, `TTS_API_KEY`, `TTS_MODEL`, optional `TTS_VOICE`.

These adapters provide a common API contract, not a guarantee that every provider supports the same audio formats, voices, languages or response schema. Confirm the selected provider's endpoint compatibility before adding credentials. Gemini native realtime audio is not implemented by these generic adapters.

## Deployment verification

A successful Vercel build confirms compilation and route registration, not provider authentication or end-to-end MCP execution. Those require a valid agent credential and real provider credentials. The health route is intentionally non-sensitive and does not prove database or provider connectivity.

## Memory-augmented reasoning

The `assistant_chat` tool retrieves up to eight owner-approved active memories using the existing PostgreSQL full-text search RPC, then adds them to the model context as explicitly untrusted reference data. Draft and archived memories are excluded. Semantic retrieval can be added as a configurable retrieval mode after a real embedding provider is configured and benchmarked.
