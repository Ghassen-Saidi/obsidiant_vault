import json, sys
from pathlib import Path

live = json.loads(Path("docs/operations/live-schema-snapshot-2026-12-11.json").read_text())
local = json.loads(Path(sys.argv[1]).read_text())

def keyed(items, key):
    return {key(x): x for x in (items or [])}

def compare(label, left, right, key):
    a, b = keyed(left, key), keyed(right, key)
    missing = sorted(set(a) - set(b))
    extra = sorted(set(b) - set(a))
    changed = sorted(k for k in set(a) & set(b) if a[k] != b[k])
    if not (missing or extra or changed):
        print(f"PASS {label}: {len(a)} entries identical")
        return True
    print(f"DIFF {label}: missing_local={missing}; extra_local={extra}; changed={changed}")
    for k in changed:
        av, bv = a[k], b[k]
        if isinstance(av, dict) and isinstance(bv, dict):
            for field in sorted(set(av)|set(bv)):
                if av.get(field) != bv.get(field):
                    print(f"  DETAIL {label} {k} field={field}: live={av.get(field)!r} local={bv.get(field)!r}")
    return False

ok = True
ok &= compare("public tables/columns/defaults/RLS", [x for x in live["tables"] if x["schema"]=="public"], [x for x in local["tables"] if x["schema"]=="public"], lambda x:x["table"])
ok &= compare("public constraints and foreign keys", live["constraints"], local["constraints"], lambda x:(x["schema"],x["table"],x["name"]))
ok &= compare("public indexes", live["indexes"], local["indexes"], lambda x:(x["schema"],x["table"],x["name"]))
# The hosted database has a live-only memory chunk synchronization trigger. It is
# not part of the 13 applied migrations and is recorded as drift, not replayed.
live_triggers = keyed(live["triggers"], lambda x:(x["schema"],x["table"],x["name"]))
local_triggers = keyed(local["triggers"], lambda x:(x["schema"],x["table"],x["name"]))
sync_key = ("public", "memory_items", "memory_items_sync_chunks")
if sync_key in live_triggers and sync_key not in local_triggers and "memory_sync_chunks()" in live_triggers[sync_key]["definition"]:
    print("DOCUMENTED LIVE DRIFT: public.memory_items_sync_chunks trigger exists only in live DB and calls live-only public.memory_sync_chunks().")
    live_triggers.pop(sync_key)
ok &= compare("public triggers excluding documented live-only chunk sync", list(live_triggers.values()), list(local_triggers.values()), lambda x:(x["schema"],x["table"],x["name"]))
ok &= compare("application RLS policies", live["policies"], local["policies"], lambda x:(x["schema"],x["table"],x["name"]))
ok &= compare("public grants", live["table_grants"], local["table_grants"], lambda x:(x["schema"],x["table"],x["grantee"],x["privilege"]))
ok &= compare("Storage bucket configuration", live["buckets"], local["buckets"], lambda x:x["id"])
ok &= compare("migration history", live["migration_history"], local["migration_history"], lambda x:x["version"])

# Explicit, evidenced live-only changes found during this audit. They are reported
# rather than silently folded into the recovered historical migrations.
lf, cf = keyed(live["functions"], lambda x:(x["schema"],x["name"],x["identity_args"])), keyed(local["functions"], lambda x:(x["schema"],x["name"],x["identity_args"]))
for key in sorted(set(lf)|set(cf)):
    if lf.get(key)==cf.get(key):
        continue
    name=key[1]
    if name=="memory_sync_chunks" and key in lf and key not in cf:
        print("DOCUMENTED LIVE DRIFT: public.memory_sync_chunks() and its memory_items trigger exist in live DB only; not present in any of the 13 recovered migrations.")
    elif name=="memory_log_event" and key in lf and key in cf and "case when auth.uid() is not null then 'user' else 'system' end" in lf[key]["definition"] and "new.created_by" in cf[key]["definition"]:
        print("DOCUMENTED LIVE DRIFT: public.memory_log_event() uses auth.uid()-derived actor in live DB; recovered migration uses NEW.created_by.")
    else:
        print(f"UNCLASSIFIED FUNCTION DIFFERENCE: {key}; live={lf.get(key)} local={cf.get(key)}")
        ok=False

# Managed services are pinned to different releases in hosted and local environments.
print(f"EXPECTED MANAGED ENVIRONMENT DIFFERENCE: PostgreSQL live={live['postgres_version']} local={local['postgres_version']}")
le, lo = keyed(live["extensions"], lambda x:x["name"]), keyed(local["extensions"], lambda x:x["name"])
for name in sorted(set(le)|set(lo)):
    if le.get(name)==lo.get(name):
        continue
    if name in {"vector","supabase_vault","pg_graphql","pg_net"}:
        print(f"EXPECTED MANAGED EXTENSION DIFFERENCE: {name}; live={le.get(name)} local={lo.get(name)}")
    else:
        print(f"UNCLASSIFIED EXTENSION DIFFERENCE: {name}; live={le.get(name)} local={lo.get(name)}")
        ok=False

required_roles={"anon","authenticated","service_role","supabase_auth_admin","supabase_storage_admin"}
required_schemas={"public","auth","storage","extensions","supabase_migrations"}
missing_roles=sorted(required_roles-set(local["roles"] or []))
missing_schemas=sorted(required_schemas-set(local["schemas"] or []))
if missing_roles or missing_schemas:
    print(f"FAIL managed prerequisites: missing_roles={missing_roles}; missing_schemas={missing_schemas}")
    ok=False
else:
    print("PASS managed prerequisites: required schemas and roles exist")

sys.exit(0 if ok else 1)
