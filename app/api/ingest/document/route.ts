import { createClient } from "@supabase/supabase-js";
import mammoth from "mammoth";
import { randomUUID } from "node:crypto";
import { ingestMemoryText, embedMemoryChunks } from "@/lib/ai/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_BYTES = 20 * 1024 * 1024;
const BUCKET = "jarvis-documents";

function safeFilename(name: string) {
  return name.normalize("NFKC").replace(/[^\\p{L}\\p{N}._-]+/gu, "_").slice(0, 120) || "document";
}

async function extractText(buffer: Buffer, mime: string, filename: string) {
  const ext = filename.toLowerCase().split(".").pop() || "";
  if (["txt","md","markdown","csv"].includes(ext) || ["text/plain","text/markdown","text/csv"].includes(mime)) {
    return buffer.toString("utf8");
  }
  if (mime === "application/pdf" || ext === "pdf") {
    const pdfModule = await import("pdf-parse");
    const parsed = await pdfModule.default(buffer);
    return parsed.text;
  }
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || ext === "docx") {
    const parsed = await mammoth.extractRawText({ buffer });
    return parsed.value;
  }
  throw new Error("Unsupported file type. Supported formats: PDF, DOCX, TXT, Markdown and CSV.");
}

export async function POST(request: Request) {
  try {
    const authorization = request.headers.get("authorization") || "";
    const token = authorization.match(/^Bearer\\s+(.+)$/i)?.[1];
    if (!token) return Response.json({ error: "Sign in required." }, { status: 401 });
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) return Response.json({ error: "Supabase is not configured." }, { status: 503 });
    const db = createClient(url, key, {
      global: { headers: { Authorization: "Bearer " + token } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data: auth, error: authError } = await db.auth.getUser(token);
    if (authError || !auth.user) return Response.json({ error: "Invalid or expired session." }, { status: 401 });

    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return Response.json({ error: "Select a document to upload." }, { status: 400 });
    if (file.size < 1 || file.size > MAX_BYTES) return Response.json({ error: "Document must be between 1 byte and 20 MB." }, { status: 413 });
    const buffer = Buffer.from(await file.arrayBuffer());
    const filename = safeFilename(file.name);
    const mime = file.type || "application/octet-stream";
    const text = (await extractText(buffer, mime, filename)).replace(/\\u0000/g, "").trim();
    if (!text) return Response.json({ error: "No readable text was extracted. Scanned PDFs require OCR, which is not enabled yet." }, { status: 422 });
    if (text.length > 100000) return Response.json({ error: "Extracted text exceeds the 100,000-character memory limit. Split the document into smaller files." }, { status: 413 });

    const objectPath = auth.user.id + "/" + randomUUID() + "-" + filename;
    const { error: uploadError } = await db.storage.from(BUCKET).upload(objectPath, buffer, {
      contentType: mime, upsert: false, metadata: { originalName: file.name, extractedChars: text.length },
    });
    if (uploadError) return Response.json({ error: "Private document upload failed: " + uploadError.message }, { status: 500 });

    try {
      const memory = await ingestMemoryText(db, auth.user.id, {
        title: file.name.slice(0, 240), content: text, memoryType: "knowledge",
        sourceType: "document", sourceRef: objectPath,
        tags: ["uploaded-document", filename.split(".").pop() || "file"],
      });

      // Keep the stored file and memory if optional embedding fails; report the failure for retry.
      let embedding: unknown;
      try {
        embedding = await embedMemoryChunks(db, auth.user.id, memory.id);
      } catch (error) {
        embedding = { configured: true, embedded: 0, error: error instanceof Error ? error.message : "Embedding failed." };
      }

      return Response.json({
        success: true, memory, document: { filename: file.name, mimeType: mime, bytes: file.size, extractedChars: text.length, storage: "private" },
        embedding,
        review: memory.status === "draft" ? "Document is awaiting approval under your configured rules." : "Document was activated because all configured approval requirements passed.",
      }, { status: 201 });
    } catch (error) {
      // Roll back the private object only when memory ingestion itself did not complete.
      await db.storage.from(BUCKET).remove([objectPath]);
      throw error;
    }
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Document ingestion failed." }, { status: 500 });
  }
}
