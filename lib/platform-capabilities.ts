export const platformCapabilityKeys = [
  "camera.capture", "files.read_selected", "desktop.app_control",
  "os.notification", "audio.record", "audio.playback",
  "vault.read", "vault.write", "jarvis.chat", "jarvis.voice",
  "memory.manage", "providers.manage", "tools.manage", "tasks.manage",
] as const;

export const platformCapabilities = [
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
