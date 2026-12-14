"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getSupabase } from "@/lib/supabase";

const supabase = getSupabase();
const panel: React.CSSProperties = { background: "#171c1b", border: "1px solid #303936", borderRadius: 14, padding: 20 };
const field: React.CSSProperties = { width: "100%", background: "#0f1413", color: "#e7e9e4", border: "1px solid #414b45", padding: 12, borderRadius: 9, boxSizing: "border-box" };
const primary: React.CSSProperties = { background: "#a5b68c", color: "#121812", border: 0, padding: "11px 16px", borderRadius: 9, cursor: "pointer", fontWeight: 700 };
const secondary: React.CSSProperties = { background: "#29322e", color: "#e7e9e4", border: "1px solid #46534b", padding: "10px 14px", borderRadius: 9, cursor: "pointer" };

export default function ProviderLabPage() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [authLoading, setAuthLoading] = useState(true);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState("");
  const [retrievedSources, setRetrievedSources] = useState<Array<{ id: string; type: "note" | "memory" | "draft"; title: string; matchMethods: string[] }>>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const [includePendingReview, setIncludePendingReview] = useState(true);
  const [files, setFiles] = useState<File[]>([]);
  const [recording, setRecording] = useState(false);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [language, setLanguage] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [results, setResults] = useState<any[]>([]);
  const [recordedUrl, setRecordedUrl] = useState("");
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (data.session?.access_token) setToken(data.session.access_token);
      else router.replace("/");
      setAuthLoading(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.access_token) setToken(session.access_token);
      else router.replace("/");
    });
    return () => listener.subscription.unsubscribe();
  }, [router]);

  async function indexMemory(memoryId: string, kind: string) {
    try {
      const response = await fetch("/api/memory/embed-pending", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ memoryId, batchSize: 12 }),
        signal: AbortSignal.timeout(30000),
      });
      const data = await response.json();
      const embedding = response.ok
        ? { ...data, pending: false }
        : { pending: false, embedded: 0, error: data.error || "Embedding failed." };
      setResults(previous => previous.map(item =>
        item.kind === kind && item.data.memory?.id === memoryId
          ? { ...item, data: { ...item.data, embedding } }
          : item
      ));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Embedding request failed.";
      setResults(previous => previous.map(item =>
        item.kind === kind && item.data.memory?.id === memoryId
          ? { ...item, data: { ...item.data, embedding: { pending: false, embedded: 0, error: message } } }
          : item
      ));
    }
  }

  async function askJarvis() {
    if (!text.trim()) return setStatus("Enter a question first.");
    setChatBusy(true); setStatus(""); setAnswer(""); setRetrievedSources([]);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ message: text, includePendingReview }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Jarvis could not answer this question.");
      setAnswer(data.answer || "The configured model returned an empty response.");
      setRetrievedSources(Array.isArray(data.retrieval?.sources) ? data.retrieval.sources : []);
      setStatus("Jarvis replied using " + (data.provider || "the configured provider") + " · " + (data.model || "selected model") +
        (data.fallbackUsed ? " · fallback used" : "") + " · " + (data.recalledNotes ?? 0) + " notes + " +
        (data.recalledMemories ?? 0) + " approved memories + " + (data.recalledDrafts ?? 0) + " review-only drafts." +
        (data.retrieval?.draftsIncluded ? " Pending drafts were explicitly included as unapproved context." : "") +
        (Array.isArray(data.retrieval?.warnings) && data.retrieval.warnings.length ? " Retrieval warnings: " + data.retrieval.warnings.join(" · ") : ""));
    } catch (error) {
      const message = error instanceof Error && error.name === "AbortError"
        ? "Jarvis timed out after 45 seconds. Your text was not saved as a memory. Try again or check AI provider routes."
        : error instanceof Error ? error.message : "Jarvis request failed.";
      setStatus(message);
    } finally {
      window.clearTimeout(timeout);
      setChatBusy(false);
    }
  }

  async function submitText() {
    if (!text.trim()) return setStatus("Enter some text first.");
    setBusy(true); setStatus("");
    try {
      const response = await fetch("/api/ingest/conversation", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ title: title.trim() || "Provider Lab text submission", content: text, memoryType: "knowledge", tags: ["provider-lab", "manual-test"] }),
        signal: AbortSignal.timeout(30000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Text submission failed.");
      setResults(previous => [{ kind: "Text", data }, ...previous]);
      setStatus("Saved to Vault. Vector indexing is running separately. Review status: " + (data.memory?.status ?? "received"));
      if (data.memory?.id) void indexMemory(data.memory.id, "Text");
      setText("");
    } catch (error) { setStatus(error instanceof Error ? error.message : "Text submission failed."); }
    finally { setBusy(false); }
  }

  async function submitFiles() {
    if (!files.length) return setStatus("Choose at least one supported document.");
    setBusy(true); setStatus("");
    try {
      const uploaded: Array<{ kind: string; data: any }> = [];
      for (const file of files) {
        const form = new FormData(); form.set("file", file);
        const response = await fetch("/api/ingest/document", { method: "POST", headers: { Authorization: "Bearer " + token }, body: form });
        const data = await response.json();
        if (!response.ok) throw new Error(file.name + ": " + (data.error || "Upload failed."));
        uploaded.push({ kind: "File · " + file.name, data });
      }
      setResults(previous => [...uploaded.reverse(), ...previous]);
      setStatus("Saved " + uploaded.length + " file(s). Vector indexing is running separately.");
      for (const item of uploaded) if (item.data.memory?.id) void indexMemory(item.data.memory.id, item.kind);
      setFiles([]);
    } catch (error) { setStatus(error instanceof Error ? error.message : "File upload failed."); }
    finally { setBusy(false); }
  }

  async function startRecording() {
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error("This browser does not support in-page audio recording. Upload an audio file instead.");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find(type => MediaRecorder.isTypeSupported(type));
      const media = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      media.ondataavailable = event => { if (event.data.size) chunks.current.push(event.data); };
      media.onstop = () => {
        const blob = new Blob(chunks.current, { type: media.mimeType || "audio/webm" });
        const file = new File([blob], "provider-lab-recording." + (blob.type.includes("mp4") ? "m4a" : "webm"), { type: blob.type });
        setAudioFile(file);
        if (recordedUrl) URL.revokeObjectURL(recordedUrl);
        setRecordedUrl(URL.createObjectURL(blob));
        stream.getTracks().forEach(track => track.stop());
      };
      recorder.current = media; media.start(); setRecording(true); setStatus("Recording… press Stop when finished.");
    } catch (error) { setStatus(error instanceof Error ? error.message : "Could not start recording."); }
  }

  function stopRecording() {
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
    setRecording(false);
  }

  async function submitVoice() {
    if (!audioFile) return setStatus("Record or select an audio file first.");
    if (audioFile.size > 5 * 1024 * 1024) return setStatus("Keep audio samples under 5 MB.");
    setBusy(true); setStatus("");
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("Could not read audio file."));
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Invalid audio data."));
        reader.readAsDataURL(audioFile);
      });
      const response = await fetch("/api/ai/provider-lab/voice", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ audioBase64: dataUrl.split(",", 2)[1], filename: audioFile.name, mimeType: audioFile.type || "application/octet-stream", language: language || undefined, title: title.trim() || undefined }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Voice submission failed.");
      setResults(previous => [{ kind: "Voice", data }, ...previous]);
      setStatus("Voice transcribed and saved as a reviewable draft. Indexing is running separately. " + (data.speech?.provider ?? "") + " · " + (data.speech?.model ?? ""));
      if (data.memory?.id) void indexMemory(data.memory.id, "Voice");
      setAudioFile(null);
    } catch (error) { setStatus(error instanceof Error ? error.message : "Voice submission failed."); }
    finally { setBusy(false); }
  }

  if (authLoading) return <main style={{ minHeight: "100vh", background: "#101513", color: "#e7e9e4", padding: 32 }}>Loading your Vault session…</main>;

  return <main style={{ minHeight: "100vh", background: "#101513", color: "#e7e9e4", fontFamily: "system-ui", padding: "28px 18px 60px" }}>
    <div style={{ maxWidth: 1040, margin: "0 auto", display: "grid", gap: 18 }}>
      <header style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <div><p style={{ color: "#a5b68c", margin: "0 0 6px", fontSize: 12, letterSpacing: 2 }}>OBSIDIAN'T VAULT · TEST WORKSPACE</p><h1 style={{ margin: 0, fontSize: 32 }}>Provider Lab</h1><p style={{ color: "#aab2aa", marginBottom: 0 }}>Send text, voice, and documents through your saved AI routes into your private Vault.</p></div>
        <div style={{ display: "flex", gap: 8 }}><button style={secondary} onClick={() => router.push("/ai")}>AI settings</button><button style={secondary} onClick={() => router.push("/")}>Back to Vault</button></div>
      </header>

      <section style={{ ...panel, display: "grid", gap: 12 }}>
        <h2 style={{ margin: 0 }}>1 · Send text</h2>
        <input style={field} value={title} onChange={event => setTitle(event.target.value)} placeholder="Optional title for this test" />
        <textarea style={{ ...field, minHeight: 150, resize: "vertical" }} value={text} onChange={event => setText(event.target.value)} placeholder="Paste notes, instructions, mixed-language text, or sample content…" />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={primary} disabled={busy || chatBusy || !token} onClick={() => void askJarvis()}>{chatBusy ? "Asking Jarvis…" : "Ask Jarvis"}</button>
          <button style={secondary} disabled={busy || chatBusy || !token} onClick={() => void submitText()}>{busy ? "Saving…" : "Save to Vault"}</button>
        </div>
        <label style={{ display: "flex", alignItems: "flex-start", gap: 9, color: "#d4ddd2", fontSize: 13 }}>
          <input type="checkbox" checked={includePendingReview} onChange={event => setIncludePendingReview(event.target.checked)} />
          <span><strong>Include my pending drafts</strong><br /><span style={{ color: "#aab2aa" }}>Lets Jarvis use your own unapproved submissions for this answer only. They remain drafts and are labelled as unverified.</span></span>
        </label>
        {answer && <article style={{ ...panel, borderColor: "#64785c", display: "grid", gap: 10 }}>
          <strong>Jarvis response</strong>
          <p style={{ color: "#e2e7df", lineHeight: 1.65, whiteSpace: "pre-wrap", margin: 0 }}>{answer}</p>
          <div style={{ borderTop: "1px solid #303936", paddingTop: 10 }}>
            <strong style={{ fontSize: 13 }}>Vault sources used ({retrievedSources.length})</strong>
            {retrievedSources.length
              ? <ul style={{ margin: "8px 0 0", paddingLeft: 20, color: "#b9c2b8", fontSize: 13 }}>
                  {retrievedSources.map(source => <li key={source.type + ":" + source.id}>{source.type}: {source.title} · {source.matchMethods.join(" + ")}</li>)}
                </ul>
              : <p style={{ color: "#aab2aa", fontSize: 13, margin: "6px 0 0" }}>No matching Vault sources were found. Try enabling pending drafts or approve relevant memories.</p>}
          </div>
        </article>}
        <p style={{ color: "#9da79e", margin: 0, fontSize: 13 }}>Ask Jarvis searches your notes and approved memories. Pending drafts can be included only when explicitly enabled. Save to Vault stores text through classification and review.</p>
      </section>

      <section style={{ ...panel, display: "grid", gap: 12 }}>
        <h2 style={{ margin: 0 }}>2 · Send voice</h2>
        <p style={{ color: "#aab2aa", margin: 0 }}>Record in your browser or upload a short recording. It will use your saved speech-to-text route, then create a draft for review.</p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {!recording ? <button style={primary} disabled={busy} onClick={() => void startRecording()}>Start recording</button> : <button style={{ ...primary, background: "#e7a1a1" }} onClick={stopRecording}>Stop recording</button>}
          <label style={{ ...secondary, display: "inline-flex", alignItems: "center" }}>Choose audio<input type="file" accept="audio/*" style={{ display: "none" }} onChange={event => { setAudioFile(event.target.files?.[0] ?? null); setRecordedUrl(""); }} /></label>
          <select style={{ ...field, width: 190 }} value={language} onChange={event => setLanguage(event.target.value)}><option value="">Auto-detect language</option><option value="en">English</option><option value="fr">French</option><option value="ar">Arabic</option><option value="tn">Tunisian Arabic</option></select>
        </div>
        {audioFile && <p style={{ margin: 0, color: "#c4d0bd" }}>{audioFile.name} · {(audioFile.size / 1024).toFixed(0)} KB</p>}
        {recordedUrl && <audio controls src={recordedUrl} style={{ width: "100%" }} />}
        <div><button style={primary} disabled={busy || !audioFile} onClick={() => void submitVoice()}>{busy ? "Transcribing and saving…" : "Transcribe & send to Vault"}</button></div>
        <p style={{ color: "#9da79e", margin: 0, fontSize: 13 }}>Maximum 5 MB per recording. Use HTTPS and grant microphone permission. Supported languages depend on your selected STT provider/model.</p>
      </section>

      <section style={{ ...panel, display: "grid", gap: 12 }}>
        <h2 style={{ margin: 0 }}>3 · Attach documents</h2>
        <p style={{ color: "#aab2aa", margin: 0 }}>Upload PDF, DOCX, TXT, Markdown, or CSV files. Each file is stored privately and its extracted text enters the memory review workflow.</p>
        <input style={field} type="file" multiple accept=".pdf,.docx,.txt,.md,.markdown,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown,text/csv" onChange={event => setFiles(Array.from(event.target.files ?? []))} />
        {files.length > 0 && <p style={{ margin: 0, color: "#c4d0bd" }}>{files.length} file(s) selected · {files.map(file => file.name).join(", ")}</p>}
        <div><button style={primary} disabled={busy || !files.length} onClick={() => void submitFiles()}>{busy ? "Uploading…" : "Upload & ingest files"}</button></div>
        <p style={{ color: "#9da79e", margin: 0, fontSize: 13 }}>Scanned PDFs need OCR, which is not enabled. Existing document endpoint limit: 20 MB per file.</p>
      </section>

      {status && <div role="status" style={{ ...panel, borderColor: status.toLowerCase().includes("failed") || status.toLowerCase().includes("error") ? "#9b5c5c" : "#64785c" }}>{status}</div>}

      <section style={{ display: "grid", gap: 12 }}>
        <div><h2 style={{ margin: 0 }}>Submission review</h2><p style={{ color: "#9da79e", margin: "5px 0 0" }}>Responses from the live Vault ingestion routes in this preview session.</p></div>
        {results.length === 0 && <div style={panel}><p style={{ color: "#aab2aa", margin: 0 }}>No submissions yet. Send a text sample, voice recording, or document to see its result here.</p></div>}
        {results.map((item, index) => <article key={index} style={{ ...panel, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}><strong>{item.kind}</strong><span style={{ color: "#a5b68c", fontSize: 13 }}>Memory status: {item.data.memory?.status ?? "processed"}</span></div>
          {item.data.transcript && <div><strong>Transcript</strong><p style={{ whiteSpace: "pre-wrap", color: "#d5d9d3" }}>{item.data.transcript}</p></div>}
          {item.data.document && <p style={{ margin: 0, color: "#b9c2b8" }}>{item.data.document.filename} · {item.data.document.extractedChars} extracted characters · {item.data.document.storage} storage</p>}
          {item.data.speech && <p style={{ margin: 0, color: "#b9c2b8" }}>STT: {item.data.speech.provider} / {item.data.speech.model} · Language: {item.data.speech.language ?? "unspecified"}</p>}
          {item.data.embedding && <p style={{ margin: 0, color: "#b9c2b8" }}>Embeddings: {item.data.embedding.embedded ?? 0} chunks · {item.data.embedding.dimensions ?? "dimension not reported"} · {item.data.embedding.reason ?? item.data.embedding.error ?? (item.data.embedding.configured ? "configured" : "not configured")}</p>}
          {item.data.memory?.auto_approval_reason && <p style={{ margin: 0, color: "#b9c2b8" }}>Review reason: {item.data.memory.auto_approval_reason}</p>}
          <details><summary style={{ cursor: "pointer", color: "#a5b68c" }}>Raw response</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "#b8c2b8", fontSize: 12 }}>{JSON.stringify(item.data, null, 2)}</pre></details>
        </article>)}
      </section>
      <footer style={{ color: "#78837b", fontSize: 12 }}>Private to your authenticated Vault account. Voice captures are forced into draft review by this lab. Files are subject to the Vault's configured approval policy.</footer>
    </div>
  </main>;
}
