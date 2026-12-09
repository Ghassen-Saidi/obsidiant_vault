import { NextRequest } from "next/server";
import { z } from "zod";
import { getRequestId, handlePlatformError, platformJson, requirePlatformUser } from "@/lib/platform-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = z.object({ deviceId: z.string().uuid() });
const updateSchema = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  appVersion: z.string().max(40).optional(),
  platformVersion: z.string().max(80).optional(),
}).refine((value) => Object.keys(value).length > 0);

type RouteContext = { params: Promise<{ deviceId: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = getRequestId(request);
  try {
    const { user, supabase } = await requirePlatformUser(request);
    const parsed = paramsSchema.safeParse(await context.params);
    if (!parsed.success) return platformJson({ error: { code: "invalid_request", message: "Invalid device ID." } }, 400);
    const { data, error } = await supabase.from("user_devices")
      .select("id,device_id,client_type,display_name,app_version,platform_version,last_seen_at,revoked_at,device_capabilities(capability_key,is_available,schema_version,last_seen_at)")
      .eq("user_id", user.id).eq("device_id", parsed.data.deviceId).maybeSingle();
    if (error) throw error;
    if (!data) return platformJson({ error: { code: "not_found", message: "Device not found." } }, 404);
    const availabilityCutoff = Date.now() - 120_000;
    return platformJson({
      id: data.id, deviceId: data.device_id, clientType: data.client_type, displayName: data.display_name,
      appVersion: data.app_version, platformVersion: data.platform_version, lastSeenAt: data.last_seen_at,
      revoked: Boolean(data.revoked_at),
      capabilities: (data.device_capabilities || []).map((item: { capability_key: string; is_available: boolean; schema_version: string | null; last_seen_at: string }) => ({ key: item.capability_key, available: item.is_available && new Date(item.last_seen_at).getTime() >= availabilityCutoff, schemaVersion: item.schema_version })),
    });
  } catch (error) { return handlePlatformError(error, requestId); }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const requestId = getRequestId(request);
  try {
    const { user, supabase } = await requirePlatformUser(request);
    const parsedParams = paramsSchema.safeParse(await context.params);
    const parsedBody = updateSchema.safeParse(await request.json().catch(() => null));
    if (!parsedParams.success || !parsedBody.success) return platformJson({ error: { code: "invalid_request", message: "Invalid device update." } }, 400);
    const patch: Record<string, string> = {};
    if (parsedBody.data.displayName !== undefined) patch.display_name = parsedBody.data.displayName;
    if (parsedBody.data.appVersion !== undefined) patch.app_version = parsedBody.data.appVersion;
    if (parsedBody.data.platformVersion !== undefined) patch.platform_version = parsedBody.data.platformVersion;
    const { data, error } = await supabase.from("user_devices").update(patch)
      .eq("user_id", user.id).eq("device_id", parsedParams.data.deviceId).is("revoked_at", null)
      .select("id,device_id,client_type,display_name,app_version,platform_version,last_seen_at").maybeSingle();
    if (error) throw error;
    if (!data) return platformJson({ error: { code: "not_found", message: "Active device not found." } }, 404);
    return platformJson({ id: data.id, deviceId: data.device_id, clientType: data.client_type, displayName: data.display_name, appVersion: data.app_version, platformVersion: data.platform_version, lastSeenAt: data.last_seen_at });
  } catch (error) { return handlePlatformError(error, requestId); }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const requestId = getRequestId(request);
  try {
    const { user, supabase } = await requirePlatformUser(request);
    const parsed = paramsSchema.safeParse(await context.params);
    if (!parsed.success) return platformJson({ error: { code: "invalid_request", message: "Invalid device ID." } }, 400);
    const { data, error } = await supabase.from("user_devices").update({ revoked_at: new Date().toISOString() })
      .eq("user_id", user.id).eq("device_id", parsed.data.deviceId).is("revoked_at", null)
      .select("id").maybeSingle();
    if (error) throw error;
    if (!data) return platformJson({ error: { code: "not_found", message: "Active device not found." } }, 404);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return handlePlatformError(error, requestId); }
}
