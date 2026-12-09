import { NextRequest } from "next/server";
import { z } from "zod";
import { getRequestId, handlePlatformError, platformJson, requirePlatformUser } from "@/lib/platform-api";
import { platformCapabilityKeys } from "@/lib/platform-capabilities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const capabilitySchema = z.object({
  key: z.enum(platformCapabilityKeys),
  available: z.boolean(),
  schemaVersion: z.string().max(40).optional(),
});
const registrationSchema = z.object({
  deviceId: z.string().uuid(),
  clientType: z.enum(["web", "android", "desktop"]),
  displayName: z.string().trim().min(1).max(100),
  appVersion: z.string().max(40).optional(),
  platformVersion: z.string().max(80).optional(),
  capabilities: z.array(capabilitySchema).max(40).default([]).superRefine((items, ctx) => {\n    const keys = items.map((item) => item.key);\n    if (new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", message: "Capability keys must be unique." });\n  }),
});

type DeviceCapabilityRow = {
  capability_key: string;
  is_available: boolean;
  schema_version: string | null;
  last_seen_at: string;
};
type DeviceRow = {
  id: string;
  device_id: string;
  client_type: "web" | "android" | "desktop";
  display_name: string;
  app_version: string | null;
  platform_version: string | null;
  last_seen_at: string;
  revoked_at: string | null;
  device_capabilities: DeviceCapabilityRow[] | null;
};

export async function GET(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    const { user, supabase } = await requirePlatformUser(request);
    const { data, error } = await supabase
      .from("user_devices")
      .select("id,device_id,client_type,display_name,app_version,platform_version,last_seen_at,revoked_at,device_capabilities(capability_key,is_available,schema_version,last_seen_at)")
      .eq("user_id", user.id)
      .is("revoked_at", null)
      .order("last_seen_at", { ascending: false });
    if (error) throw error;
    const availabilityCutoff = Date.now() - 120_000;
    return platformJson({ items: ((data || []) as DeviceRow[]).map((device) => ({
      id: device.id,
      deviceId: device.device_id,
      clientType: device.client_type,
      displayName: device.display_name,
      appVersion: device.app_version,
      platformVersion: device.platform_version,
      lastSeenAt: device.last_seen_at,
      revoked: Boolean(device.revoked_at),
      capabilities: (device.device_capabilities || []).map((capability) => ({
        key: capability.capability_key, available: capability.is_available && new Date(capability.last_seen_at).getTime() >= availabilityCutoff, schemaVersion: capability.schema_version,
      })),
    })) });
  } catch (error) {
    return handlePlatformError(error, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    const { user, supabase } = await requirePlatformUser(request);
    const parsedBody = registrationSchema.safeParse(await request.json().catch(() => null));
    if (!parsedBody.success) return platformJson({ error: { code: "invalid_request", message: "The device registration payload is invalid.", issues: parsedBody.error.issues } }, 400);
    const body = parsedBody.data;
    const { data: existingDevice, error: lookupError } = await supabase.from("user_devices")\n      .select("id,revoked_at").eq("user_id", user.id).eq("device_id", body.deviceId).maybeSingle();\n    if (lookupError) throw lookupError;\n    if (existingDevice?.revoked_at) return platformJson({ error: { code: "device_revoked", message: "This device was revoked. Register a new device installation instead." } }, 409);\n\n    const { data: device, error } = await supabase.from("user_devices").upsert({
      user_id: user.id,
      device_id: body.deviceId,
      client_type: body.clientType,
      display_name: body.displayName,
      app_version: body.appVersion || null,
      platform_version: body.platformVersion || null,
      last_seen_at: new Date().toISOString(),
    }, { onConflict: "user_id,device_id" }).select("id,device_id,client_type,display_name,app_version,platform_version,last_seen_at,revoked_at").single();
    if (error) throw error;
    if (device.revoked_at) return platformJson({ error: { code: "device_revoked", message: "This device was revoked. Register a new device installation instead." } }, 409);

    if (body.capabilities.length) {
      const rows = body.capabilities.map((item) => ({
        user_id: user.id, device_row_id: device.id,
        capability_key: item.key, is_available: item.available,
        schema_version: item.schemaVersion || null, last_seen_at: new Date().toISOString(),
      }));
      const { error: capabilityError } = await supabase.from("device_capabilities").upsert(rows, { onConflict: "device_row_id,capability_key" });
      if (capabilityError) throw capabilityError;
    }
    return platformJson({ id: device.id, deviceId: device.device_id, clientType: device.client_type, displayName: device.display_name, appVersion: device.app_version, platformVersion: device.platform_version, lastSeenAt: device.last_seen_at }, 201);
  } catch (error) {
    if (error instanceof z.ZodError) return platformJson({ error: { code: "invalid_request", message: "The device registration payload is invalid.", issues: error.issues } }, 400);
    return handlePlatformError(error, requestId);
  }
}
