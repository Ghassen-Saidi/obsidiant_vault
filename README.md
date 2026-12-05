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