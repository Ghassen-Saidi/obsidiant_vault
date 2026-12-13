export const dynamic = "force-dynamic";
export async function GET() {
  return Response.json({
    status: "ok",
    service: "obsidiant-vault",
    capabilities: { memoryMcp: true, aiMcp: true, vectorSearch: Boolean(process.env.EMBEDDING_API_BASE_URL && process.env.EMBEDDING_API_KEY) },
    timestamp: new Date().toISOString(),
  }, { headers: { "Cache-Control": "no-store" } });
}
