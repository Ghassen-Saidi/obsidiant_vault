import { z } from "zod";
import {
  authenticateVaultRequest, deleteCapabilityRoute, listCapabilityRoutes, saveCapabilityRoute,
  type Capability,
} from "@/lib/ai/provider-vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const capabilities = ["reasoning", "classification", "embeddings", "speech_to_text", "text_to_speech"] as const;
const Input = z.object({
  capability: z.enum(capabilities),
  primaryCredentialId: z.string().uuid(),
  primaryModel: z.string().trim().min(1).max(200),
  fallbackChain: z.array(z.object({
    credentialId: z.string().uuid(),
    model: z.string().trim().min(1).max(200),
  })).max(20).default([]),
}).superRefine((value, ctx) => {
  const ids = [value.primaryCredentialId, ...value.fallbackChain.map(item => item.credentialId)];
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: "custom", path: ["fallbackChain"], message: "A credential may only appear once in a route. Other enabled keys from the primary provider rotate automatically." });
  }
});

export async function GET(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    return Response.json(await listCapabilityRoutes(auth.user.id));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not load AI routes." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    const parsed = Input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid route." }, { status: 400 });
    const route = await saveCapabilityRoute(auth.user.id, parsed.data);
    return Response.json({ success: true, route });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not save AI route." }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    const capability = new URL(request.url).searchParams.get("capability");
    if (!capabilities.includes(capability as any)) return Response.json({ error: "A valid capability is required." }, { status: 400 });
    await deleteCapabilityRoute(auth.user.id, capability as Capability);
    return Response.json({ success: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not delete AI route." }, { status: 500 });
  }
}
