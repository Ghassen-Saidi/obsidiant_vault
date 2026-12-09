import { NextRequest } from "next/server";
import { getRequestId, handlePlatformError, platformJson, requirePlatformUser } from "@/lib/platform-api";
import { platformCapabilities } from "@/lib/platform-capabilities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    const { user, supabase } = await requirePlatformUser(request);
    const [{ count: pendingApprovals, error: approvalError }, { count: activeDevices, error: deviceError }] = await Promise.all([
      supabase.from("agent_approvals").select("id", { count: "exact", head: true }).eq("user_id", user.id).eq("status", "pending").gt("expires_at", new Date().toISOString()),
      supabase.from("user_devices").select("id", { count: "exact", head: true }).eq("user_id", user.id).is("revoked_at", null),
    ]);
    if (approvalError) throw approvalError;
    if (deviceError) throw deviceError;
    return platformJson({
      userId: user.id,
      apiVersion: "1.0.0",
      activeDevices: activeDevices || 0,
      pendingApprovals: pendingApprovals || 0,
      capabilities: platformCapabilities,
      capabilitiesUrl: "/api/v1/capabilities",
    });
  } catch (error) {
    return handlePlatformError(error, requestId);
  }
}
