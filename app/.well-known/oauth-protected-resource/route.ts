export const dynamic = "force-dynamic";

export async function GET() {
  const resource = process.env.MCP_RESOURCE_URL;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!resource || !supabaseUrl) {
    return Response.json({ error: "MCP OAuth metadata is not configured." }, { status: 503 });
  }
  const authorizationServer = supabaseUrl.replace(/\/$/, "") + "/auth/v1";
  return Response.json({
    resource,
    authorization_servers: [authorizationServer],
    scopes_supported: ["openid", "email", "profile"],
    bearer_methods_supported: ["header"],
    resource_documentation: "https://obsidiant-vault-git-main-ghassaidien03-5526s-projects.vercel.app/agents"
  }, {
    headers: { "Cache-Control": "public, max-age=300", "Content-Type": "application/json" }
  });
}
