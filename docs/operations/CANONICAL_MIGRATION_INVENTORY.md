# Canonical Supabase Migration Inventory

**Status:** audit snapshot — 2026-12-11  
**Production project:** `nutknyokjxcporaeccrn`  
**Repository baseline:** `main` at `5b7e58436c6c5f6284737428f87979478619b9e7`  
**Audit branch:** `audit/canonical-migration-inventory`

## Safety boundary

This document records a read-only reconciliation. It does not apply, repair, rename, reorder, or roll back any production migration. The live Supabase migration history is the authority for what has already been applied. Do not replay a migration because its SQL file is missing or its filename differs.

## Applied migration ledger

The live `supabase_migrations.schema_migrations` table contains 13 applied versions. It also retains the original SQL statement array for all entries except `20261206000100`, whose statements array is empty.

| Applied version | Applied name | Source candidate in inspected Git refs | Reconciliation status |
|---|---|---|---|
| `20261205224530` | `create_private_vault_schema` | Not found in inspected main or feature-branch trees | SQL retained in live migration history; source file recovery required |
| `20261205224804` | `enforce_folder_ownership_for_notes` | Not found in inspected main or feature-branch trees | SQL retained in live migration history; source file recovery required |
| `20261205224819` | `index_vault_relationships` | Not found in inspected main or feature-branch trees | SQL retained in live migration history; source file recovery required |
| `20261206000100` | `create_agent_access` | `supabase/migrations/20261206000100_create_agent_access.sql` on main and inspected branches | Git source exists; live history has no statements to hash-compare |
| `20261206003048` | `create_memory_engine` | `20261206003048_create_memory_engine.sql` on memory, completion and credential branches | Raw SQL MD5 differs; semantic/normalised diff required |
| `20261208192808` | `add_vector_memory_search` | `20261208192808_add_vector_memory_search.sql` on completion and credential branches | Raw SQL MD5 differs; semantic/normalised diff required |
| `20261208194408` | `hybrid_memory_and_private_documents` | `20261208210000_hybrid_memory_and_private_documents.sql` on completion and credential branches | Filename version differs; raw SQL MD5 differs; semantic diff required |
| `20261208201257` | `per_rule_memory_approval_settings` | `20261208223000_per_rule_memory_approval_settings.sql` on completion and credential branches | SQL MD5 matches applied SQL; filename version differs |
| `20261208201339` | `add_trusted_assessment_approval_rule` | `20261208224500_add_trusted_assessment_approval_rule.sql` on completion and credential branches | SQL MD5 matches applied SQL; filename version differs |
| `20261208202345` | `memory_classification_metadata` | `20261208230000_memory_classification_metadata.sql` on main and multiplatform branch | SQL MD5 matches applied SQL; filename version differs |
| `20261208205816` | `ai_provider_vault_and_model_routes` | Not found in inspected main or feature-branch trees | SQL retained in live migration history; source file recovery required |
| `20261208215923` | `ai_credential_sharing` | `20261208210000_ai_credential_sharing.sql` on completion and credential branches | Raw SQL MD5 differs; live SQL includes a conditional constraint-creation block absent from the inspected branch file; preserve applied SQL as authority |
| `20261208230227` | `atomic_ai_credential_usage` | `20261208000100_atomic_ai_credential_usage.sql` on credential branch | Raw SQL MD5 differs; semantic/normalised diff required |

## Additional migration found but not applied

The multiplatform feature branch contains:

- `20261209110000_multiplatform_device_registry.sql`

It creates `user_devices` and `device_capabilities`. Those tables are absent from the live database and this version is not in the 13-entry applied migration history. Treat it as pending feature work, not as a production migration to repair or replay.

## Evidence and interpretation

- The live migration ledger was queried directly, including `version`, `name`, and retained `statements`.
- The live SQL hashes were compared with the corresponding Git file contents for eight source candidates.
- Exact raw SQL MD5 matches were confirmed for the per-rule approval settings, trusted-assessment approval rule, and classification metadata migrations.
- Raw SQL MD5 mismatches do not by themselves prove a behavioural difference: whitespace, comments, and formatting can change a hash. They require a normalised SQL comparison.
- The credential-sharing mismatch is known to include a substantive guard difference: the applied SQL checks for the constraint before adding it, while the inspected branch file adds it directly.
- The applied SQL for the first three Vault migrations and provider/model-route migration remains recoverable from the live migration history even though matching files were not found in the inspected branch trees.
- The live schema contains provider credential and model-route tables. Both have RLS enabled and no direct browser-role policies; this is consistent with the server-mediated access design.

## Required remediation sequence

1. Export and preserve the 13-entry live migration ledger, including every retained SQL statement, into a restricted audit artifact. Do not include secrets.
2. Recover missing source files from the exact applied SQL statements for versions `20261205224530`, `20261205224804`, `20261205224819`, and `20261208205816`.
3. Compare the applied SQL against every candidate Git migration. Normalise only formatting for comparison; preserve the original applied SQL as the canonical recovery source.
4. Reconcile the filename/version discrepancies in an isolated branch. Never rename an already-applied migration and then replay it against production.
5. Verify the full canonical directory against the live ledger: exactly one source file per applied version, with a recorded checksum and provenance.
6. Run local migration validation and isolated-database replay tests. Do not use the production project for replay.
7. Review the pending multiplatform migration separately, including its API and RLS tests. Do not mix it into the applied-migration recovery ledger.
8. Only after these checks, prepare a reviewed PR. No merge or production deployment is authorised by this inventory.

## Known production defect to keep visible

The applied credential-sharing migration constrains `ai_credential_usage.outcome` to `success`, `provider_error`, and `quota_denied`. The applied atomic reservation function attempts to insert `pending`. This is a confirmed function/constraint conflict. It must be repaired in a new forward-only migration after isolated tests; do not edit or replay either historical migration.

## Backup and restore workstream

The separate private backup repository is at `Ghassen-Saidi/obsidiant-vault-backups`, branch `feat/encrypted-backup-foundation`.

- The latest observed CI run (#5) completed successfully. It runs synthetic archive integrity/tamper tests, Storage exporter fixtures, and an age encryption/decryption round trip.
- These tests do not validate a live Supabase database/Auth export or an isolated restore.
- The backup architecture record explicitly blocks scheduled backups until Auth export, database restore, Storage export/restore, and encryption-key handling have been validated.
- No live export, isolated restore, backup asset publication, or schedule enablement was performed during this audit.

## Production freeze

No production database writes, migration applications, Vercel deployments, Git merges, provider-key additions, Storage writes/deletes, or backup schedule enablement are part of this audit. Continue remediation only in isolated branches and disposable test targets.
