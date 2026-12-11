# Canonical Supabase Migration Inventory

**Status:** recovered canonical ledger — 2026-12-11  
**Production project:** `nutknyokjxcporaeccrn`  
**Repository baseline:** `main` at `5b7e58436c6c5f6284737428f87979478619b9e7`  
**Audit branch:** `audit/canonical-migration-inventory`

## Safety boundary

This is a reconciliation and source-recovery change only. No production migration was applied, rolled back, renamed in the database, or replayed. The live `supabase_migrations.schema_migrations` ledger is authoritative for the applied versions. The canonical migration files below reproduce the applied SQL; do not replay them against production.

## Result

- Supabase reports **13 applied migration versions**.
- The audit branch now contains **13 matching files** under `supabase/migrations/`, one for each applied version.
- **12 of 12 migrations with SQL retained in Supabase history match their canonical Git files byte-for-byte** (exact text and character length).
- `20261206000100_create_agent_access.sql` exists in the original `main` tree and is present in the canonical directory. Supabase retained no SQL statements for that history row, so an exact comparison against the database ledger is not possible. Treat its Git file as source provenance, not a database-verified checksum.
- A second copy of each applied SQL file is retained under `docs/operations/recovered-applied-migrations/` as an audit archive. Those copies are documentation/evidence only; the canonical executable migration directory is `supabase/migrations/`.

## Applied migration ledger

| Applied version | Applied name | Canonical file | Verification |
|---|---|---|---|
| `20261205224530` | `create_private_vault_schema` | `20261205224530_create_private_vault_schema.sql` | Exact match to Supabase statements |
| `20261205224804` | `enforce_folder_ownership_for_notes` | `20261205224804_enforce_folder_ownership_for_notes.sql` | Exact match to Supabase statements |
| `20261205224819` | `index_vault_relationships` | `20261205224819_index_vault_relationships.sql` | Exact match to Supabase statements |
| `20261206000100` | `create_agent_access` | `20261206000100_create_agent_access.sql` | Git source exists; Supabase history has no statements for comparison |
| `20261206003048` | `create_memory_engine` | `20261206003048_create_memory_engine.sql` | Exact match to Supabase statements |
| `20261208192808` | `add_vector_memory_search` | `20261208192808_add_vector_memory_search.sql` | Exact match to Supabase statements |
| `20261208194408` | `hybrid_memory_and_private_documents` | `20261208194408_hybrid_memory_and_private_documents.sql` | Exact match to Supabase statements |
| `20261208201257` | `per_rule_memory_approval_settings` | `20261208201257_per_rule_memory_approval_settings.sql` | Exact match to Supabase statements |
| `20261208201339` | `add_trusted_assessment_approval_rule` | `20261208201339_add_trusted_assessment_approval_rule.sql` | Exact match to Supabase statements |
| `20261208202345` | `memory_classification_metadata` | `20261208202345_memory_classification_metadata.sql` | Exact match to Supabase statements |
| `20261208205816` | `ai_provider_vault_and_model_routes` | `20261208205816_ai_provider_vault_and_model_routes.sql` | Exact match to Supabase statements |
| `20261208215923` | `ai_credential_sharing` | `20261208215923_ai_credential_sharing.sql` | Exact match to Supabase statements |
| `20261208230227` | `atomic_ai_credential_usage` | `20261208230227_atomic_ai_credential_usage.sql` | Exact match to Supabase statements |

## Filename/version discrepancies resolved in the audit branch

Several feature-branch files used timestamps different from the versions recorded by Supabase. The audit branch now uses the actual applied versions above. This is a source-control reconciliation only; no applied database history was changed.

The applied SQL for credential sharing is preserved exactly, including its conditional constraint-creation logic. Do not replace it with a feature-branch variant merely because the latter has a similar name.

## Provenance classification

| Class | Count | Meaning |
|---|---:|---|
| Reconstructed from applied history; exact SQL verified | 12 | SQL was recovered from the live `schema_migrations.statements` array and matches the canonical file byte-for-byte. |
| Source preserved; exact live SQL unverified | 1 | `20261206000100_create_agent_access.sql` was retained from the existing Git source because the live history row has no SQL statement array. |
| Live-only drift | 2 function differences plus 1 trigger | `memory_sync_chunks()` and `memory_items_sync_chunks` exist only in the live database; `memory_log_event()` has a live actor-attribution change. These are not inserted into historical migrations. |
| Removed non-applied timestamp | 1 | `20261208230000_memory_classification_metadata.sql` was not a version in the applied ledger. The actual applied version is `20261208202345`. |

The duplicate timestamp removal did not remove or rename an applied migration. The canonical directory uses the exact 13 versions from the live ledger. The isolated replay report records the successful clean replay and schema comparison, as well as the known R2 defect.

## Pending multiplatform migration

The multiplatform feature branch contains `20261209110000_multiplatform_device_registry.sql`. It creates `user_devices` and `device_capabilities`, which are absent from the live database and not present in the 13-entry applied ledger. It is pending feature work and must remain separate from this recovered applied-migration set.

## Confirmed production defect — forward-only remediation required

The applied credential-sharing migration constrains `ai_credential_usage.outcome` to `success`, `provider_error`, and `quota_denied`. The applied atomic reservation function attempts to insert `pending`. This is a confirmed function/constraint conflict. Fix it only through a new forward-only migration after isolated tests. Do not edit or replay either historical migration.

## Validation still required before merge

1. Run a clean local/CI migration replay against an isolated disposable PostgreSQL/Supabase-compatible target, in version order.
2. Compare the resulting schema with the live schema using a reviewed schema diff.
3. Verify RLS policies, grants, functions, triggers, indexes, and extensions—not only table existence.
4. Review the `create_agent_access` SQL against the current schema and PR history because Supabase did not retain its statement array.
5. Review the migration recovery PR; do not merge automatically.

## Backup and restore workstream

The separate private backup repository is `Ghassen-Saidi/obsidiant-vault-backups`, branch `feat/encrypted-backup-foundation`.

- Existing CI validates synthetic archive integrity/tamper detection, Storage exporter fixtures, and an `age` encryption/decryption round trip.
- Draft PR #1 adds fail-closed checks for empty source directories and archive output inside the source directory.
- PR #1 CI run #6 completed successfully.
- These checks do **not** validate a live Supabase database export, managed Auth recovery, or a real isolated restore.
- No live export, restore, backup publication, or schedule enablement has been performed.
- Scheduled backups remain disabled until the complete restore drill and encryption-key recovery procedure pass.

## Production freeze

No production database writes, migration applications, Vercel deployments, Git merges, provider-key additions, Storage writes/deletes, or backup schedule enablement were performed. Continue only in isolated branches and disposable test targets.
