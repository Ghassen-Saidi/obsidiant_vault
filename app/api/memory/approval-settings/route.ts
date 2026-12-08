import { createClient } from "@supabase/supabase-js";
import { DEFAULT_APPROVAL_SETTINGS } from "@/lib/ai/approval-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const keys = Object.keys(DEFAULT_APPROVAL_SETTINGS) as Array<keyof typeof DEFAULT_APPROVAL_SETTINGS>;

async function getUser(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer\\s+(.+)$/i)?.[1];
  if (!token) return { error: "Sign in required.", status: 401 as const };
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return { error: "Supabase is not configured.", status: 503 as const };
  const db = createClient(url, key, { global: { headers: { Authorization: "Bearer " + token } }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return { error: "Invalid or expired session.", status: 401 as const };
  return { db, user: data.user };
}
export async function GET(request: Request) {
  const auth = await getUser(request);
  if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
  const { data, error } = await auth.db.from("memory_approval_settings").select("*").eq("user_id", auth.user.id).maybeSingle();
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ settings: { ...DEFAULT_APPROVAL_SETTINGS, ...(data ?? {}) } });
}
export async function PUT(request: Request) {
  const auth = await getUser(request);
  if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return Response.json({ error: "Expected a settings object." }, { status: 400 });
  const update: Record<string, boolean | number> = {};
  for (const key of keys) {
    if (!(key in body)) continue;
    const value = body[key];
    if (key === "minimum_auto_approval_confidence") {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) return Response.json({ error: "minimum_auto_approval_confidence must be between 0 and 1." }, { status: 400 });
      update[key] = value;
    } else {
      if (typeof value !== "boolean") return Response.json({ error: key + " must be boolean." }, { status: 400 });
      update[key] = value;
    }
  }
  if (!Object.keys(update).length) return Response.json({ error: "No recognized settings were provided." }, { status: 400 });
  const { data, error } = await auth.db.from("memory_approval_settings").upsert({ user_id: auth.user.id, ...update, updated_at: new Date().toISOString() }, { onConflict: "user_id" }).select("*").single();
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ settings: { ...DEFAULT_APPROVAL_SETTINGS, ...data } });
}
