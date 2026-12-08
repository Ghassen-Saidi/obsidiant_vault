# Obsidian't Vault

A private Markdown knowledge workspace built with Next.js, Supabase Auth/PostgreSQL/RLS and Vercel.

## Local setup
1. Copy `.env.example` to `.env.local`.
2. Add the Supabase URL and publishable key.
3. Install dependencies with `npm install`.
4. Run `npm run dev`.

## AI / JARVIS integration

Authenticated MCP endpoints:

- `/api/mcp` — vault notes, folders, attachments and approval-controlled actions.
- `/api/memory/mcp` — long-term memory CRUD, links, timeline and context retrieval.
- `/api/ai/mcp` — provider status, embedding tests, text ingestion, vector indexing and semantic search.
- `/api/health` — basic service health.

Use an agent credential created in **AI Agents** or the configured Supabase OAuth flow. Do not commit secrets.

See [docs/MEMORY_ENGINE.md](docs/MEMORY_ENGINE.md) and [docs/AI_INTEGRATION.md](docs/AI_INTEGRATION.md) for setup, schema and limitations.

### Embedding configuration (when credentials are ready)

Set server-side variables in Vercel:

```env
EMBEDDING_PROVIDER=openai-compatible
EMBEDDING_API_BASE_URL=https://<provider-endpoint>/v1
EMBEDDING_API_KEY=
EMBEDDING_MODEL=Qwen/Qwen3-Embedding-0.6B
EMBEDDING_DIMENSIONS=1024
```

The adapter validates the returned dimensions. Model and dimension must remain consistent for all stored vectors. A deterministic mock provider exists for isolated testing only; semantic retrieval rejects mock vectors.

## Security and data

- Keep this repository private.
- Supabase secret keys and model API keys are server-only.
- Existing owner-scoped RLS is preserved.
- Agent-created memories are drafts until owner approval.
- Permanent deletion remains subject to explicit owner approval.
- Existing notes, folders and storage data are not moved or rewritten.
