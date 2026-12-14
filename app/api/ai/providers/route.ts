import { z } from "zod";
import {
  authenticateVaultRequest, encryptSecret, listCredentials, validateProviderBaseUrl,
} from "@/lib/ai/provider-vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({
  provider: z.enum(["openrouter", "gemini", "groq", "cloudflare", "openai-compatible"]),
  label: z.string().trim().min(1).max(100),
  apiKey: z.string().min(8).max(4096),
  accountId: z.string().regex(/^[a-f0-9]{32}$/i, "Cloudflare Account ID must be 32 hexadecimal characters.").optional(),
  priority: z.number().int().min(1).max(999).default(100),
  metadata: z.object({ baseUrl: z.string().max(500).optional() }).strict().default({}),
}).superRefine((value, ctx) => {
  if (value.provider === "cloudflare" && !value.accountId) ctx.addIssue({ code: "custom", path: ["accountId"], message: "Cloudflare Account ID is required." });
  if (value.provider === "openai-compatible" && !value.metadata.baseUrl) ctx.addIssue({ code: "custom", path: ["metadata", "baseUrl"], message: "A public HTTPS base URL is required for OpenAI-compatible credentials." });
  if (value.provider !== "openai-compatible" && value.metadata.baseUrl) ctx.addIssue({ code: "custom", path: ["metadata", "baseUrl"], message: "A custom base URL is only valid for OpenAI-compatible credentials." });
});

export async function GET(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    return Response.json({ credentials: await listCredentials(auth.user.id) });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not load providers." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    const parsed = Input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
    const value = parsed.data;
    const metadata = {
      ...(value.provider === "openai-compatible" ? { baseUrl: validateProviderBaseUrl(value.metadata.baseUrl) } : {}),
      ...(value.accountId ? { accountId: value.accountId } : {}),
    };
    const encrypted = encryptSecret(value.apiKey);
    const { data, error } = await auth.db.from("ai_provider_credentials").insert({
      user_id: auth.user.id, provider: value.provider, label: value.label, priority: value.priority, metadata, ...encrypted,
    }).select("id,provider,label,is_enabled,priority,metadata,last_tested_at,last_test_status,created_at").single();
    if (error) throw new Error(error.message);
    return Response.json({ credential: data }, { status: 201 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not save credential." }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    const body = await request.json().catch(() => null) as {
      id?: unknown; label?: unknown; priority?: unknown; is_enabled?: unknown; apiKey?: unknown;
      accountId?: unknown; baseUrl?: unknown;
    } | null;
    if (!body || typeof body.id !== "string") return Response.json({ error: "Credential id required." }, { status: 400 });

    const { data: current, error: readError } = await auth.db.from("ai_provider_credentials")
      .select("id,provider,metadata").eq("id", body.id).eq("user_id", auth.user.id).maybeSingle();
    if (readError || !current) return Response.json({ error: "Credential not found." }, { status: 404 });

    const patch: Record<string, unknown> = {};
    if (body.label !== undefined) {
      if (typeof body.label !== "string" || !body.label.trim() || body.label.trim().length > 100) return Response.json({ error: "Label must be 1–100 characters." }, { status: 400 });
      patch.label = body.label.trim();
    }
    if (body.priority !== undefined) {
      if (!Number.isInteger(body.priority) || Number(body.priority) < 1 || Number(body.priority) > 999) return Response.json({ error: "Priority must be an integer from 1 to 999." }, { status: 400 });
      patch.priority = body.priority;
    }
    if (body.is_enabled !== undefined) {
      if (typeof body.is_enabled !== "boolean") return Response.json({ error: "is_enabled must be boolean." }, { status: 400 });
      if (!body.is_enabled) {
        const { data: routes, error: routeError } = await auth.db.from("ai_model_routes")
          .select("capability,primary_credential_id,fallback_chain").eq("user_id", auth.user.id);
        if (routeError) throw new Error(routeError.message);
        const referenced = (routes ?? []).some((route: any) => route.primary_credential_id === body.id ||
          (Array.isArray(route.fallback_chain) && route.fallback_chain.some((item: any) => item?.credentialId === body.id)));
        if (referenced) return Response.json({ error: "This credential is used by a saved capability route. Update or remove that route before disabling the credential." }, { status: 409 });
      }
      patch.is_enabled = body.is_enabled;
    }
    if (body.apiKey !== undefined) {
      if (typeof body.apiKey !== "string" || body.apiKey.length < 8 || body.apiKey.length > 4096) return Response.json({ error: "A replacement API key must be 8–4096 characters." }, { status: 400 });
      Object.assign(patch, encryptSecret(body.apiKey));
    }

    if (body.accountId !== undefined || body.baseUrl !== undefined) {
      const metadata = { ...((current.metadata ?? {}) as Record<string, unknown>) };
      if (body.accountId !== undefined) {
        if (current.provider !== "cloudflare") return Response.json({ error: "Account ID can only be set for Cloudflare credentials." }, { status: 400 });
        if (typeof body.accountId !== "string" || !/^[a-f0-9]{32}$/i.test(body.accountId)) return Response.json({ error: "Cloudflare Account ID must be 32 hexadecimal characters." }, { status: 400 });
        metadata.accountId = body.accountId;
      }
      if (body.baseUrl !== undefined) {
        if (current.provider !== "openai-compatible") return Response.json({ error: "Base URL can only be set for OpenAI-compatible credentials." }, { status: 400 });
        metadata.baseUrl = validateProviderBaseUrl(body.baseUrl);
      }
      patch.metadata = metadata;
    }

    if (!Object.keys(patch).length) return Response.json({ error: "No supported credential changes were supplied." }, { status: 400 });
    const { error } = await auth.db.from("ai_provider_credentials").update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", body.id).eq("user_id", auth.user.id);
    if (error) throw new Error(error.message);
    return Response.json({ success: true, credentials: await listCredentials(auth.user.id) });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not update credential." }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    const body = await request.json().catch(() => null) as { id?: unknown } | null;
    if (!body || typeof body.id !== "string") return Response.json({ error: "Credential id required." }, { status: 400 });
    const { data: routes, error: routeError } = await auth.db.from("ai_model_routes")
      .select("capability,primary_credential_id,fallback_chain").eq("user_id", auth.user.id);
    if (routeError) throw new Error(routeError.message);
    const references = (routes ?? []).filter((route: any) => route.primary_credential_id === body.id ||
      (Array.isArray(route.fallback_chain) && route.fallback_chain.some((item: any) => item?.credentialId === body.id)))
      .map((route: any) => route.capability);
    if (references.length) return Response.json({ error: "Credential is still used by these routes: " + references.join(", ") + ". Update or remove them first." }, { status: 409 });
    const { error } = await auth.db.from("ai_provider_credentials").delete().eq("id", body.id).eq("user_id", auth.user.id);
    if (error) throw new Error(error.message);
    return Response.json({ success: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not delete credential." }, { status: 400 });
  }
}
