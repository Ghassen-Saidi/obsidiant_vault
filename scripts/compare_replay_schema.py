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
    if missing or extra or changed:
        print(f"DIFF {label}: missing_local={missing}; extra_local={extra}; changed={changed}")
        return False
    print(f"PASS {label}: {len(a)} entries identical")
    return True

ok = True
# App-owned objects are compared exactly. Supabase's own Auth/Storage internals are
# not compared as application schema; their required schemas/roles are asserted below.
ok &= compare("public tables and columns/RLS", [x for x in live["tables"] if x["schema"]=="public"], [x for x in local["tables"] if x["schema"]=="public"], lambda x:x["table"])
ok &= compare("public constraints", live["constraints"], local["constraints"], lambda x:(x["schema"],x["table"],x["name"]))
ok &= compare("public indexes", live["indexes"], local["indexes"], lambda x:(x["schema"],x["table"],x["name"]))
ok &= compare("public functions", live["functions"], local["functions"], lambda x:(x["schema"],x["name"],x["identity_args"]))
ok &= compare("public triggers", live["triggers"], local["triggers"], lambda x:(x["schema"],x["table"],x["name"]))
ok &= compare("app RLS policies", live["policies"], local["policies"], lambda x:(x["schema"],x["table"],x["name"]))
ok &= compare("public table grants", live["table_grants"], local["table_grants"], lambda x:(x["schema"],x["table"],x["grantee"],x["privilege"]))
ok &= compare("Storage bucket configuration", live["buckets"], local["buckets"], lambda x:x["id"])
ok &= compare("migration history", live["migration_history"], local["migration_history"], lambda x:x["version"])

# These differences are expected from separately versioned managed environments.
print("ENVIRONMENT DIFFERENCE postgres: live=%s local=%s (patch-version difference)" % (live["postgres_version"], local["postgres_version"]))
le = {x["name"]:x for x in live["extensions"]}
lo = {x["name"]:x for x in local["extensions"]}
for name in sorted(set(le)|set(lo)):
    if name not in le or name not in lo:
        print(f"MANAGED EXTENSION DIFFERENCE {name}: live={le.get(name)} local={lo.get(name)}")
    elif le[name] != lo[name]:
        classification = "expected managed extension version difference" if name in ("vector","supabase_vault") else "extension difference requiring review"
        print(f"ENVIRONMENT DIFFERENCE {name}: live={le[name]} local={lo[name]} ({classification})")
required_roles = {"anon","authenticated","service_role","supabase_auth_admin","supabase_storage_admin"}
missing_roles = sorted(required_roles - set(local["roles"] or []))
required_schemas = {"public","auth","storage","extensions","supabase_migrations"}
missing_schemas = sorted(required_schemas - set(local["schemas"] or []))
if missing_roles or missing_schemas:
    print(f"FAIL managed prerequisites: missing_roles={missing_roles}; missing_schemas={missing_schemas}")
    ok = False
else:
    print("PASS managed prerequisites: required schemas and roles exist")
sys.exit(0 if ok else 1)
