import { NextRequest } from "next/server";
import { getRequestId, handlePlatformError, platformJson, requirePlatformUser } from "@/lib/platform-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const capabilities = [
  { key: "vault.read", execution: "cloud", requiresOnlineDevice: false, description: "Read notes, folders, attachments and vault metadata." },
  { key: "vault.write", execution: "cloud", requiresOnlineDevice: false, description: "Create and edit vault content." },
  { key: "jarvis.chat", execution: "cloud", requiresOnlineDevice: false, description: "Run Jarvis conversations and reasoning." },
  { key: "jarvis.voice", execution: "cloud", requiresOnlineDevice: false, description: "Use configured speech recognition and synthesis providers." },
  { key: "memory.manage", execution: "cloud", requiresOnlineDevice: false, description: "Search, review and manage persistent memory." },
  { key: "providers.manage", execution: "cloud", requiresOnlineDevice: false, description: "Manage personal providers, model routes and credential sharing." },
  { key: "tools.manage", execution: "cloud", requiresOnlineDevice: false, description: "Manage integrations, MCP connections and tool permissions." },
  { key: "tasks.manage", execution: "cloud", requiresOnlineDevice: false, description: "Create, inspect, approve, cancel and monitor tasks." },
  { key: "camera.capture", execution: "device", requiresOnlineDevice: true, description: "Capture an image from an authorized device camera." },
  { key: "files.read_selected", execution: "device", requiresOnlineDevice: true, description: "Read files explicitly selected or shared from a device." },
  { key: "desktop.app_control", execution: "device", requiresOnlineDevice: true, description: "Control approved desktop applications through the local agent." },
  { key: "os.notification", execution: "device", requiresOnlineDevice: true, description: "Display notifications on a registered device." },
  { key: "audio.record", execution: "device", requiresOnlineDevice: true, description: "Record audio using an authorized device microphone." },
  { key: "audio.playback", execution: "device", requiresOnlineDevice: true, description: "Play audio on an authorized device." },
] as const;

export async function GET(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    await requirePlatformUser(request);
    return platformJson({ items: capabilities, version: "1.0.0" });
  } catch (error) {
    return handlePlatformError(error, requestId);
  }
}
