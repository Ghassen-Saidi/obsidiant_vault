import { NextRequest } from "next/server";
import { z } from "zod";
import { getRequestId, handlePlatformError, platformJson, requirePlatformUser } from "@/lib/platform-api";
import { platformCapabilityKeys } from "@/lib/platform-capabilities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const heartbeatSchema = z.object({
  capabilities: z.array(z.object({
    key: z.enum(platformCapabilityKeys),
    available: z.boolean(),
    schemaVersion: z.string().max(40).optional(),
  })).max(40).default([]).superRefine((items, ctx) => {\n    const keys = items.map((item) => item.key);\n    if (new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", message: "Capability keys must be unique." });\n  }),
});

type RouteContext = { params: Promise<{ deviceId: string }> };

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = getRequestId(request);
  try {
    const { user, supabase } = await requirePlatformUser(request);
    const params = await context.params;
    const deviceId = z.string().uuid().safeParse(params.deviceId);
    const body = heartbeatSchema.safeParse(await request.json().catch(() => null));
    if (!deviceId.success || !body.success) return platformJson({ error: { code: "invalid_request", message: "Invalid heartbeat payload." } }, 400);

    const now = new Date().toISOString();
    const { data: device, error } = await supabase.from("user_devices")
      .update({ last_seen_at: now })
      .eq("user_id", user.id).eq("device_id", deviceId.data).is("revoked_at", null)
      .select("id").maybeSingle();
    if (error) throw error;
    if (!device) return platformJson({ error: { code: "not_found", message: "Active device not found." } }, 404);

    if (body.data.capabilities.length) {
      const rows = body.data.capabilities.map((item) => ({
        user_id: user.id, device_row_id: device.id, capability_key: item.key,
        is_available: item.available, schema_version: item.schemaVersion || null, last_seen_at: now,
      }));
      const { error: capabilityError } = await supabase.from("device_capabilities").upsert(rows, { onConflict: "device_row_id,capability_key" });
      if (capabilityError) throw capabilityError;
    }
    return platformJson({ acceptedAt: now });
  } catch (error) {
    if (error instanceof z.ZodError) return platformJson({ error: { code: "invalid_request", message: "Invalid heartbeat payload." } }, 400);
    return handlePlatformError(error, requestId);
  }
}
