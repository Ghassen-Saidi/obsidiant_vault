# Obsidian't Vault

A private, browser-based Markdown knowledge workspace inspired by Obsidian.

## Stack
- Next.js App Router + TypeScript
- Supabase Auth + PostgreSQL + Row Level Security
- Markdown with GFM, wiki-style links, folders, tags, favorites and backlinks
- Vercel deployment

## Local setup
1. Copy `.env.example` to `.env.local`.
2. Add your Supabase project URL and publishable key.
3. Install dependencies with `npm install`.
4. Run `npm run dev`.

The database migration is managed in the connected Supabase project. Notes are stored in Supabase, never in this repository. RLS restricts rows and attachment objects to their owner.

## Privacy
The repository should remain private. The vault requires authentication. Do not add note exports, service-role keys, or private note content to source control.

## AI agent access (MCP)

The vault exposes an authenticated, remote Model Context Protocol server at:

`https://obsidiant-vault-git-main-ghassaidien03-5526s-projects.vercel.app/api/mcp`

The MCP endpoint provides tools for vault overview, note search and retrieval, note creation and editing, appending Markdown, archiving/restoring, folder organization, backlinks, knowledge graph retrieval, attachment listing, and owner-approved deletion requests.

### Security model

- Each agent gets its own revocable credential from `/agents`.
- Personal credentials are high-entropy opaque tokens; only SHA-256 hashes are stored.
- OAuth access tokens are supported for ChatGPT and other OAuth-capable MCP clients.
- The server uses a server-only Supabase secret key. It is never exposed to browser code.
- Every note, folder, approval and attachment query is explicitly scoped to the authenticated vault owner's user ID.
- Existing RLS on `notes`, `folders`, and Storage is preserved. The new agent tables also have RLS and column-level grants.
- Permanent note/folder deletion is queued for owner approval in `/agents`; an agent can execute it only after approval, and the server rechecks ownership and folder emptiness.
- Agent operations are recorded in `agent_activity`.

### Required Vercel environment variables

Add these to Production, Preview and Development:

- `SUPABASE_SECRET_KEY`: the Supabase project's server-only Secret API key. Do not use a `NEXT_PUBLIC_` prefix.
- `MCP_RESOURCE_URL`: `https://obsidiant-vault-git-main-ghassaidien03-5526s-projects.vercel.app/api/mcp`

The existing `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` remain unchanged.

### Enable OAuth for ChatGPT

1. In Supabase, open **Authentication → OAuth Server** and enable OAuth 2.1.
2. Set the authorization path to `/oauth/consent`.
3. Enable dynamic client registration if offered. Supabase Auth will provide the OAuth discovery, authorization, token, JWKS and refresh endpoints.
4. In **Authentication → URL Configuration**, keep the production Site URL and add `https://obsidiant-vault-git-main-ghassaidien03-5526s-projects.vercel.app/oauth/consent` to Redirect URLs (also allow the consent path in preview if you test preview deployments).
5. In **Authentication → Hooks**, enable the Custom Access Token hook and select `public.mcp_resource_audience_hook`. This binds OAuth-issued tokens to the exact MCP resource URL. The function leaves ordinary email magic-link sessions unchanged.
6. Check that the OAuth discovery endpoint is reachable at `https://nutknyokjxcporaeccrn.supabase.co/.well-known/oauth-authorization-server/auth/v1`.

The consent page explicitly describes read/write vault permissions. The OAuth provider's built-in scopes (`openid`, `email`, `profile`) identify the user; the vault permission explanation is shown separately because Supabase's standard OAuth scopes are identity scopes, not database permissions.

### Connect clients

- **ChatGPT:** Add a custom MCP server/plugin using the HTTPS endpoint above and select OAuth. The server publishes protected-resource metadata at `/.well-known/oauth-protected-resource`.
- **OpenCode / Claude Code / other clients supporting custom HTTP headers:** create a credential at `/agents`, then configure Streamable HTTP with `Authorization: Bearer <credential>`.
- **Claude Desktop or stdio-only clients:** use an HTTP-to-stdio bridge such as `mcp-remote` if required by that client.

Example generic remote configuration:

```json
{
  "mcpServers": {
    "obsidiant-vault": {
      "type": "http",
      "url": "https://obsidiant-vault-git-main-ghassaidien03-5526s-projects.vercel.app/api/mcp",
      "headers": {
        "Authorization": "Bearer ${OBSIDIAN_VAULT_TOKEN}"
      }
    }
  }
}
```

Keep the token in the client's secret store or environment, never in Git.

### Database migration

The agent credential, approval and audit tables are defined in `supabase/migrations/20261206000100_create_agent_access.sql`. The migration was applied to the connected Supabase project without modifying or moving existing note data.


Production deployment protection: Vercel SSO protection remains enabled for Preview deployments, while the Production deployment URL is reachable by MCP clients. The app itself still requires Supabase sign-in, and the MCP endpoint requires an OAuth access token or a separately issued agent credential.
