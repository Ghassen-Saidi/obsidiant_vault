import { createClient } from "@supabase/supabase-js";
import { ingestMemoryText, embedMemoryChunks } from "@/lib/ai/memory";
import { embeddingConfig } from "@/lib/ai/embeddings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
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
    const body = await request.json() as {
      title?: string; content?: string; memoryType?: "personal"|"knowledge"|"project"|"episodic"|"operational";
      confidence?: number; isSensitive?: boolean; tags?: string[]; conversationRef?: string;
    };
    if (typeof body.title !== "string" || typeof body.content !== "string" || !body.title.trim() || !body.content.trim()) {
      return Response.json({ error: "Provide a title and extracted conversation memory." }, { status: 400 });
    }
    if (body.content.length > 100000) return Response.json({ error: "Conversation memory exceeds 100,000 characters." }, { status: 413 });
    // Explicit capture only: never silently ingest all chats or raw transcripts.
    // Personal/project/episodic content remains in draft under the hybrid policy.
    const memory = await ingestMemoryText(db, auth.user.id, {
      title: body.title, content: body.content, memoryType: body.memoryType ?? "episodic",
      sourceType: "conversation", sourceRef: body.conversationRef?.slice(0, 2000),
      confidence: Math.min(1, Math.max(0, body.confidence ?? 0.8)),
      isSensitive: body.isSensitive === true, forceReview: true, tags: body.tags ?? ["conversation-capture"],
    });
    const config = embeddingConfig();
    const embedding = config.configured
      ? await embedMemoryChunks(db, auth.user.id, memory.id)
      : { configured: false, embedded: 0, reason: "Embedding credentials have not been configured." };
    return Response.json({
      success: true, memory, embedding,
      review: memory.status === "draft" ? "Conversation memory is awaiting approval under your configured rules." : "Conversation memory was activated because all configured approval requirements passed.",
    }, { status: 201 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Conversation ingestion failed." }, { status: 500 });
  }
}
