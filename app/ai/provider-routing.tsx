"use client";

import { useEffect, useMemo, useState } from "react";

type Capability = "reasoning" | "classification" | "embeddings" | "speech_to_text" | "text_to_speech";
type Credential = { id: string; provider: string; label: string; is_enabled: boolean; metadata?: Record<string, unknown> };
type Fallback = { credentialId: string; model: string };
type Route = { id?: string; capability: Capability; primary_credential_id: string; primary_model: string; fallback_chain: Fallback[] };
type Model = { id: string; name?: string; description?: string; task?: string };
type Draft = { primaryCredentialId: string; primaryModel: string; fallbackChain: Fallback[] };

const capabilities: Array<{ id: Capability; title: string; description: string }> = [
  { id: "reasoning", title: "Reasoning & chat", description: "The main Jarvis chat and agent reasoning model." },
  { id: "classification", title: "Memory classification", description: "Classifies memories and checks potentially sensitive content." },
  { id: "embeddings", title: "Embeddings & semantic search", description: "Creates vectors for memory chunks and semantic retrieval." },
  { id: "speech_to_text", title: "Speech to text", description: "Transcribes recordings, including multilingual speech when supported by the selected model." },
  { id: "text_to_speech", title: "Text to speech", description: "Generates spoken responses from text." },
];

const field: React.CSSProperties = { width: "100%", background: "#0f1413", color: "#e7e9e4", border: "1px solid #414b45", padding: 10, borderRadius: 8, minWidth: 0 };
const button: React.CSSProperties = { background: "#a5b68c", color: "#121812", border: 0, padding: "9px 13px", borderRadius: 8, cursor: "pointer", fontWeight: 650 };
const panel: React.CSSProperties = { background: "#171c1b", border: "1px solid #303936", borderRadius: 12, padding: 16, marginTop: 12 };

export default function ProviderRoutingPanel({ token, credentials }: { token: string; credentials: Credential[] }) {
  const [routes, setRoutes] = useState<Route[]>([]);
  const [drafts, setDrafts] = useState<Record<Capability, Draft>>({} as Record<Capability, Draft>);
  const [models, setModels] = useState<Record<string, Model[]>>({});
  const [loadingModels, setLoadingModels] = useState<string | null>(null);
  const [saving, setSaving] = useState<Capability | null>(null);
  const [testing, setTesting] = useState<Capability | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<Capability, string>>>({});
  const [sttAudioFile, setSttAudioFile] = useState<File | null>(null);
  const [message, setMessage] = useState("");

  const enabled = useMemo(() => credentials.filter(item => item.is_enabled), [credentials]);

  async function loadRoutes() {
    const response = await fetch("/api/ai/routes", { headers: { Authorization: "Bearer " + token } });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load capability routes.");
    const nextRoutes = (data.routes ?? []) as Route[];
    setRoutes(nextRoutes);
    const next = {} as Record<Capability, Draft>;
    for (const capability of capabilities) {
      const existing = nextRoutes.find(item => item.capability === capability.id);
      next[capability.id] = existing ? {
        primaryCredentialId: existing.primary_credential_id,
        primaryModel: existing.primary_model,
        fallbackChain: Array.isArray(existing.fallback_chain) ? existing.fallback_chain.map(item => ({ credentialId: item.credentialId, model: item.model })) : [],
      } : { primaryCredentialId: "", primaryModel: "", fallbackChain: [] };
    }
    setDrafts(next);
  }

  useEffect(() => {
    if (!token) return;
    loadRoutes().catch(error => setMessage(error instanceof Error ? error.message : "Could not load routes."));
  }, [token]);

  async function discover(credentialId: string) {
    if (!credentialId) return;
    setLoadingModels(credentialId);
    try {
      const response = await fetch("/api/ai/providers/models", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ credentialId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Model discovery failed.");
      setModels(previous => ({ ...previous, [credentialId]: (data.models ?? []) as Model[] }));
      setMessage("Loaded " + (data.models?.length ?? 0) + " model entries. Select or enter the model ID for this capability.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Model discovery failed.");
    } finally {
      setLoadingModels(null);
    }
  }

  function update(capability: Capability, patch: Partial<Draft>) {
    setDrafts(previous => ({ ...previous, [capability]: { ...previous[capability], ...patch } }));
  }

  function addFallback(capability: Capability) {
    const draft = drafts[capability];
    if (!draft) return;
    const used = [draft.primaryCredentialId, ...draft.fallbackChain.map(item => item.credentialId)];
    const credentialId = enabled.find(item => !used.includes(item.id))?.id ?? "";
    update(capability, { fallbackChain: [...draft.fallbackChain, { credentialId, model: "" }] });
  }

  function updateFallback(capability: Capability, index: number, patch: Partial<Fallback>) {
    const fallbackChain = drafts[capability].fallbackChain.map((item, i) => i === index ? { ...item, ...patch } : item);
    update(capability, { fallbackChain });
  }

  async function save(capability: Capability) {
    const draft = drafts[capability];
    if (!draft?.primaryCredentialId || !draft.primaryModel.trim()) {
      setMessage("Choose a primary enabled credential and enter its exact model ID.");
      return;
    }
    if (draft.fallbackChain.some(item => !item.credentialId || !item.model.trim())) {
      setMessage("Complete or remove every fallback before saving.");
      return;
    }
    setSaving(capability);
    setMessage("");
    try {
      const response = await fetch("/api/ai/routes", {
        method: "PUT", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({
          capability, primaryCredentialId: draft.primaryCredentialId, primaryModel: draft.primaryModel.trim(),
          fallbackChain: draft.fallbackChain.map(item => ({ credentialId: item.credentialId, model: item.model.trim() })),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save route.");
      await loadRoutes();
      setMessage("Saved " + capability.replaceAll("_", " ") + " route.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save route.");
    } finally {
      setSaving(null);
    }
  }

  async function testRoute(capability: Capability) {
    setTesting(capability);
    setMessage("");
    try {
      const body: Record<string, unknown> = { capability };
      if (capability === "speech_to_text") {
        if (!sttAudioFile) throw new Error("Choose an audio sample before testing speech-to-text.");
        if (sttAudioFile.size > 3 * 1024 * 1024) throw new Error("Use an audio sample smaller than 3 MB.");
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error("Could not read the selected audio file."));
          reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Invalid audio file data."));
          reader.readAsDataURL(sttAudioFile);
        });
        body.audioBase64 = dataUrl.split(",", 2)[1];
        body.filename = sttAudioFile.name;
        body.mimeType = sttAudioFile.type || "application/octet-stream";
      }
      const response = await fetch("/api/ai/routes/test", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Route test failed.");
      const summary = [
        data.provider + " · " + data.model,
        data.fallbackUsed ? "fallback used" : "primary route",
        data.attemptedModels ? data.attemptedModels + " attempts" : "",
        data.details?.dimensions ? data.details.dimensions + " dimensions" : "",
        data.details?.bytes ? data.details.bytes + " audio bytes" : "",
        data.details?.transcriptCharacters ? data.details.transcriptCharacters + " transcript characters" : "",
      ].filter(Boolean).join(" · ");
      setTestResults(previous => ({ ...previous, [capability]: summary }));
      setMessage(capability.replaceAll("_", " ") + " test passed: " + summary);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Route test failed.";
      setTestResults(previous => ({ ...previous, [capability]: "Failed: " + message }));
      setMessage(capability.replaceAll("_", " ") + " test failed: " + message);
    } finally {
      setTesting(null);
    }
  }

  async function remove(capability: Capability) {
    if (!window.confirm("Remove the " + capability.replaceAll("_", " ") + " route? Requests will use the legacy fallback, if configured.")) return;
    try {
      const response = await fetch("/api/ai/routes?capability=" + encodeURIComponent(capability), { method: "DELETE", headers: { Authorization: "Bearer " + token } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not remove route.");
      await loadRoutes();
      setMessage("Removed " + capability.replaceAll("_", " ") + " route.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not remove route.");
    }
  }

  function credentialSelect(value: string, onChange: (value: string) => void, exclude: string[] = []) {
    return <select value={value} onChange={event => onChange(event.target.value)} style={field}>
      <option value="">Select an enabled credential…</option>
      {enabled.filter(item => !exclude.includes(item.id) || item.id === value).map(item =>
        <option key={item.id} value={item.id}>{item.label} · {item.provider}</option>
      )}
    </select>;
  }

  function modelInput(value: string, onChange: (value: string) => void, credentialId: string, id: string) {
    const listId = "models-" + id;
    return <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 6 }}>
      <input list={listId} value={value} onChange={event => onChange(event.target.value)} placeholder="Exact model ID" style={field} />
      <datalist id={listId}>{(models[credentialId] ?? []).map(model => <option key={model.id} value={model.id}>{model.name ?? model.id}{model.task ? " · " + model.task : ""}</option>)}</datalist>
      <button type="button" disabled={!credentialId || loadingModels === credentialId} onClick={() => void discover(credentialId)} style={{ ...button, whiteSpace: "nowrap", opacity: !credentialId || loadingModels === credentialId ? 0.6 : 1 }}>
        {loadingModels === credentialId ? "Loading…" : "Load models"}
      </button>
    </div>;
  }

  return <section style={{ marginTop: 24 }}>
    <h2 style={{ marginBottom: 4 }}>Capability routing</h2>
    <p style={{ color: "#a3ad9e", marginTop: 4 }}>Each capability has its own primary model and ordered provider fallbacks. Additional enabled keys for the primary provider are rotated automatically. API keys are decrypted only on the server.</p>
    {message && <p role="status" style={{ background: "#263329", padding: 10, borderRadius: 8 }}>{message}</p>}
    {!enabled.length && <p style={{ color: "#f0c982" }}>Add and enable a provider credential before configuring routes.</p>}
    {capabilities.map(capability => {
      const draft = drafts[capability.id] ?? { primaryCredentialId: "", primaryModel: "", fallbackChain: [] };
      const existing = routes.some(item => item.capability === capability.id);
      const testResult = testResults[capability.id];
      return <article key={capability.id} style={panel}>
        <div style={{ display: "flex", alignItems: "start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div><strong>{capability.title}</strong><p style={{ color: "#a3ad9e", margin: "4px 0 12px" }}>{capability.description}</p></div>
          <span style={{ fontSize: 12, color: existing ? "#b6d09b" : "#a3ad9e" }}>{existing ? "Route saved" : "No saved route"}</span>
        </div>
        <label style={{ display: "grid", gap: 6, marginBottom: 10 }}>
          <span>Primary credential</span>
          {credentialSelect(draft.primaryCredentialId, value => update(capability.id, { primaryCredentialId: value }), draft.fallbackChain.map(item => item.credentialId))}
        </label>
        <label style={{ display: "grid", gap: 6, marginBottom: 12 }}>
          <span>Primary model ID</span>
          {modelInput(draft.primaryModel, value => update(capability.id, { primaryModel: value }), draft.primaryCredentialId, capability.id + "-primary")}
        </label>
        <div style={{ borderTop: "1px solid #303936", paddingTop: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <strong>Ordered fallbacks</strong><button type="button" onClick={() => addFallback(capability.id)} disabled={enabled.length < 2} style={{ ...button, opacity: enabled.length < 2 ? 0.5 : 1 }}>Add fallback</button>
          </div>
          {!draft.fallbackChain.length && <p style={{ color: "#87928a", fontSize: 13 }}>No explicit cross-provider fallbacks. Other enabled keys for the primary provider are automatically tried first.</p>}
          {draft.fallbackChain.map((fallback, index) => <div key={index} style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 8, alignItems: "end", marginTop: 10 }}>
            <label style={{ display: "grid", gap: 5 }}><span>Fallback {index + 1} credential</span>{credentialSelect(fallback.credentialId, value => updateFallback(capability.id, index, { credentialId: value }), [draft.primaryCredentialId, ...draft.fallbackChain.filter((_, i) => i !== index).map(item => item.credentialId)])}</label>
            <label style={{ display: "grid", gap: 5 }}><span>Fallback model ID</span>{modelInput(fallback.model, value => updateFallback(capability.id, index, { model: value }), fallback.credentialId, capability.id + "-fallback-" + index)}</label>
            <button type="button" onClick={() => update(capability.id, { fallbackChain: draft.fallbackChain.filter((_, i) => i !== index) })} style={{ ...button, background: "#3a2c2c", color: "#f1c6c6" }}>Remove</button>
          </div>)}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
          <button type="button" onClick={() => void save(capability.id)} disabled={saving === capability.id || !enabled.length} style={{ ...button, opacity: saving === capability.id || !enabled.length ? 0.6 : 1 }}>{saving === capability.id ? "Saving…" : "Save route"}</button>
          {existing && <button type="button" onClick={() => void remove(capability.id)} style={{ ...button, background: "#3a2c2c", color: "#f1c6c6" }}>Remove route</button>}
          {existing && <button type="button" onClick={() => void testRoute(capability.id)} disabled={testing === capability.id} style={{ ...button, opacity: testing === capability.id ? 0.6 : 1 }}>{testing === capability.id ? "Testing…" : "Test route"}</button>}
        </div>
        {capability.id === "speech_to_text" && existing && <label style={{ display: "grid", gap: 6, marginTop: 12 }}>
          <span>Audio sample for STT route test (maximum 3 MB)</span>
          <input type="file" accept="audio/*" onChange={event => setSttAudioFile(event.target.files?.[0] ?? null)} style={{ color: "#e7e9e4" }}/>
          {sttAudioFile && <span style={{ color: "#a3ad9e", fontSize: 12 }}>{sttAudioFile.name} · {(sttAudioFile.size / 1024).toFixed(0)} KB</span>}
        </label>}
        {testResult && <p role="status" style={{ color: testResult.startsWith("Failed:") ? "#f3a8a8" : "#b6d09b", marginTop: 10, fontSize: 13 }}>{testResult}</p>}
      </article>;
    })}
  </section>;
}
