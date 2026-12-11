# Isolated migration replay report

**Date:** 2026-12-11  
**Target:** Disposable Supabase local stack in GitHub Actions  
**Production project:** `nutknyokjxcporaeccrn` — read-only comparison only  
**Recovery branch:** `audit/canonical-migration-inventory`  
**Harness:** stacked draft PR #9

## Executive result

**Clean replay and the application-schema comparison passed. The initial core smoke suite passed; the expanded smoke suite has one test-script syntax error that has been corrected and is awaiting rerun.**

Evidence: [GitHub Actions run #2 — successful clean replay](https://github.com/Ghassen-Saidi/obsidiant_vault/actions/runs/48842110887).

The run:
- Started a disposable Supabase local stack.
- Reset the local database to an empty state.
- Applied all 13 recovered migrations in the exact recorded version order.
- Verified that the migration ledger contained exactly the expected 13 versions.
- Confirmed required Auth/Storage schemas and roles existed.
- Ran the RLS, memory, full-text/vector search, provider/sharing, Storage, and known-R2 smoke tests.
- Stopped the local stack.

No migration failed. The expected R2 quota-reservation CHECK violation was caught and reported explicitly by the test; it was not treated as a migration failure or repaired.

## 1. Clean replay evidence

The local stack's startup initialized its managed schemas and roles. The explicit `supabase db reset --local` then recreated the local database and applied migrations in this order:

1. `20261205224530_create_private_vault_schema.sql`
2. `20261205224804_enforce_folder_ownership_for_notes.sql`
3. `20261205224819_index_vault_relationships.sql`
4. `20261206000100_create_agent_access.sql`
5. `20261206003048_create_memory_engine.sql`
6. `20261208192808_add_vector_memory_search.sql`
7. `20261208194408_hybrid_memory_and_private_documents.sql`
8. `20261208201257_per_rule_memory_approval_settings.sql`
9. `20261208201339_add_trusted_assessment_approval_rule.sql`
10. `20261208202345_memory_classification_metadata.sql`
11. `20261208205816_ai_provider_vault_and_model_routes.sql`
12. `20261208215923_ai_credential_sharing.sql`
13. `20261208230227_atomic_ai_credential_usage.sql`

The verification step compared the ordered versions from `supabase_migrations.schema_migrations` against the expected list and asserted a count of exactly 13. It passed.

## 2. Environment prerequisites

### Disposable local environment

| Component | Local replay |
|---|---|
| PostgreSQL | 17.6 |
| `vector` | 0.8.0, schema `extensions` |
| `supabase_vault` | 0.3.1, schema `vault` |
| `pgcrypto` | 1.3 |
| `pg_stat_statements` | 1.11 |
| `uuid-ossp` | 1.1 |
| Additional local managed extensions | `pg_graphql` 1.5.11; `pg_net` 0.19.5 |
| Required roles | `anon`, `authenticated`, `service_role`, `supabase_auth_admin`, `supabase_storage_admin` |
| Required schemas | `auth`, `storage`, `extensions`, `supabase_migrations` |

### Connected environment (read-only baseline)

| Component | Connected project |
|---|---|
| PostgreSQL | 17.12 |
| `vector` | 0.8.2 |
| `supabase_vault` | 0.3.2 |
| `pgcrypto` | 1.3 |
| `pg_stat_statements` | 1.11 |
| `uuid-ossp` | 1.1 |

The local stack has `pg_graphql` and `pg_net` enabled while the connected project's extension inventory does not list them. PostgreSQL patch version, vector version, and Supabase Vault version differ. These are managed-environment release differences to record, not migration failures. The local environment is a Supabase-managed stack, not bare PostgreSQL; it supplies the Auth and Storage schemas, roles, tables, and helper functions required by the migrations. No manual SQL bootstrap was run.

The local replay created the two expected private buckets:
- `jarvis-documents`, private, 20 MiB limit.
- `vault-attachments`, private, 15 MiB limit.

## 3. Behavioral smoke tests

The successful run #2 exercised the following disposable fixtures inside a transaction and rolled them back:

| Test | Result | Scope/limitation |
|---|---|---|
| Two Auth test users | Pass | Synthetic identities only |
| Owner-scoped notes/folders | Pass | Owner A can write; Owner B cannot read A's rows or write as A |
| Memory insertion | Pass | `memory_items` insert |
| Memory event logging | Pass | Insert trigger creates `created` event |
| Chunk creation | Pass | Explicit `memory_chunks` insert; this does not prove automatic chunk generation |
| Full-text search | Pass | `search_memory_items` returns the fixture |
| Vector search | Pass | `search_memory_semantic` returns the fixture |
| Provider schema | Pass | Service-role credential and model-route inserts |
| Sharing schema | Pass | Service-role share-request and grant inserts |
| Storage privacy | Pass | Cross-user row visibility denied for a private `vault-attachments` object row |
| R2 quota reservation | Expected failure confirmed | Function attempts `outcome='pending'`, rejected by `ai_credential_usage_outcome_check` |

The first successful smoke suite tested Storage row-level privacy on `vault-attachments`. The expanded suite adds the same check for `jarvis-documents` and verifies authenticated users cannot directly read provider-credential tables. Run #11 applied all 13 migrations and passed schema comparison, but the expanded smoke script then failed on a malformed DO-block terminator (test harness syntax, not a migration failure). That terminator has been corrected in the test PR; the rerun is pending.

The Storage smoke test uses a synthetic `storage.objects` row. It does not yet prove file-byte upload/download privacy through the Storage HTTP API.

## 4. Schema comparison and live drift

A read-only live schema snapshot is retained at `docs/operations/live-schema-snapshot-2026-12-11.json`. The replay harness captures a like-for-like local snapshot and compares application-owned:
- tables, columns, defaults, and RLS flags;
- primary, unique, check, and foreign-key constraints;
- indexes;
- functions and triggers;
- RLS policies;
- table grants;
- Storage bucket configuration;
- migration history.

The first comparison attempt failed because the live snapshot and local snapshot used different query scopes. The live snapshot was regenerated from the same SQL used by the local harness. The corrected comparison completed in [Actions run #11](https://github.com/Ghassen-Saidi/obsidiant_vault/actions/runs/48847501162) and reported:
- 15 public tables/column/default/RLS definitions identical.
- 91 public constraints/foreign keys identical.
- 56 public indexes identical.
- 4 application triggers identical after excluding the documented live-only chunk-sync trigger.
- 20 application and selected Storage RLS policies identical.
- 308 public grants identical.
- 2 Storage bucket configurations identical.
- 13 migration-history entries identical.
- Six remaining application functions identical; the two differences are the documented live-only/modified memory functions below.

**Result:** no unexplained application-schema differences were reported by the corrected comparator. Managed Supabase internal Storage tables/constraints are platform-owned; the comparison checks the Vault's Storage policies and bucket configuration rather than trying to make those managed internals byte-identical.

### Confirmed live-only drift from direct inspection

These objects exist in the connected database but are not created by any of the 13 recovered migrations:

1. `public.memory_sync_chunks()` and trigger `memory_items_sync_chunks`, defined as an AFTER INSERT OR UPDATE OF content trigger on `public.memory_items`. This trigger automatically rebuilds memory chunks from the memory item's content.
2. The connected `public.memory_log_event()` uses `auth.uid()` to assign event actor (`user` when authenticated, otherwise `system`). The recovered migration's function uses `NEW.created_by`.

Classification: **documented live drift**. These objects must not be silently inserted into historical migrations. Decide separately whether they should become new forward-only migrations after provenance and behavior review.

## 5. R2 known defect — not repaired

The recovered `ai_credential_sharing` migration constrains usage outcomes to:
- `success`
- `provider_error`
- `quota_denied`

The recovered `reserve_ai_credential_usage()` inserts `pending`. The isolated smoke test confirms that the insert fails specifically on `ai_credential_usage_outcome_check`. This is the expected known structural failure and remains for a separate corrective migration.

## 6. Migration provenance

- 12 migrations have SQL retained in Supabase's applied migration history; their canonical files match the retained SQL exactly.
- `20261206000100_create_agent_access.sql` is preserved from the existing Git source. Supabase's ledger has no statement array for it, so exact live-SQL comparison remains unverified.
- The removed `20261208230000_memory_classification_metadata.sql` timestamp is not an applied version. The actual applied version is `20261208202345`.
- No applied production migration was renamed, renumbered, replayed, or modified.
- No recovered historical SQL was functionally improved.

## 7. Acceptance gate status

| Gate | Status |
|---|---|
| All 13 migrations apply cleanly | **Pass** |
| Exact 13-version history | **Pass** |
| Managed prerequisites documented | **Pass** |
| Two-user owner RLS smoke tests | **Pass** |
| Memory event, manual chunk, full-text/vector tests | **Pass** |
| Provider and sharing schema inserts | **Pass** |
| Private Storage row privacy | **Pass for vault-attachments; second bucket/API test pending** |
| R2 defect separately documented | **Pass** |
| Complete application schema comparison | **Pass; documented live drift and managed-version differences only** |
| Exact source for agent-access migration | **Source preserved / exact live SQL unverified** |
| Repeatable CI clean replay | **One complete successful replay; second run passed migrations/schema and awaits corrected expanded smoke rerun** |

## 8. Safety

All test data was synthetic and inserted only into the disposable local environment inside a rolled-back transaction. The workflow has no production database URL, production service-role key, or production API key. No production database write, migration, deployment, or Supabase development branch was created.

The replay proves that the 13-file canonical migration set can initialize a local Supabase environment. It does not yet close the schema-comparison gate or prove a complete application/backup restore.
