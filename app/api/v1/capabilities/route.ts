import { NextRequest } from "next/server";
import { getRequestId, handlePlatformError, platformJson, requirePlatformUser } from "@/lib/platform-api";
import { platformCapabilities } from "@/lib/platform-capabilities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    await requirePlatformUser(request);
    return platformJson({ items: platformCapabilities, version: "1.0.0" });
  } catch (error) {
    return handlePlatformError(error, requestId);
  }
}
