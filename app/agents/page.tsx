"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getSupabase } from "@/lib/supabase";

type AgentToken = { id: string; name: string; token_prefix: string; scopes: string[]; created_at: string; last_used_at: string | null; revoked_at: string | null };
type Approval = { id: string; action_type: string; action_payload: Record<string, unknown>; status: string; created_at: string; expires_at: string; agent_token_id: string | null };
type Activity = { id: number; action: string; target_type: string | null; target_id: string | null; details: Record<string, unknown>; created_at: string };
type OAuthGrant = { id: string; client_id: string; client_name: string; scopes: string[]; created_at: string; updated_at: string };

const supabase = getSupabase();


function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function digest(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default function AgentsPage() {
  const [userId, setUserId] = useState<string | null>(null);
  const [tokens, setTokens] = useState<AgentToken[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [oauthGrants, setOauthGrants] = useState<OAuthGrant[]>([]);
  const [endpoint, setEndpoint] = useState("/api/mcp");
  const [name, setName] = useState("My AI agent");
  const [newToken, setNewToken] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const { data: sessionData } = await supabase.auth.getSession();
    const user = sessionData.session?.user;
    if (!user) { setLoading(false); return; }
    setUserId(user.id);
    setEndpoint(window.location.origin + "/api/mcp");
    const [tokenResult, approvalResult, activityResult] = await Promise.all([
      supabase.from("agent_tokens").select("id,name,token_prefix,scopes,created_at,last_used_at,revoked_at").eq("user_id", user.id).order("created_at", { ascending: false }),
      supabase.from("agent_approvals").select("id,action_type,action_payload,status,created_at,expires_at,agent_token_id").eq("user_id", user.id).order("created_at", { ascending: false }).limit(50),
      supabase.from("agent_activity").select("id,action,target_type,target_id,details,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(25),
    ]);
    if (tokenResult.error || approvalResult.error || activityResult.error) setMessage(tokenResult.error?.message || approvalResult.error?.message || activityResult.error?.message || "Could not load agent settings.");
    setTokens((tokenResult.data || []) as AgentToken[]);
    setApprovals((approvalResult.data || []) as Approval[]);
    setActivity((activityResult.data || []) as Activity[]);
    const grantsResult = await supabase.auth.oauth.getUserGrants();
    if (!grantsResult.error) setOauthGrants((grantsResult.data || []) as OAuthGrant[]);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const createToken = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!userId || !name.trim()) return;
    setBusy(true); setMessage(""); setNewToken("");
    const random = new Uint8Array(32);
    crypto.getRandomValues(random);
    const token = "ovk_live_" + toBase64Url(random);
    const tokenHash = await digest(token);
    const tokenPrefix = token.slice(0, 16);
    const { error } = await supabase.from("agent_tokens").insert({
      user_id: userId,
      name: name.trim(),
      token_hash: tokenHash,
      token_prefix: tokenPrefix,
      scopes: ["vault:read", "vault:write"],
    });
    setBusy(false);
    if (error) { setMessage(error.message); return; }
    setNewToken(token);
    setMessage("Credential created. Copy it now; it will not be shown again.");
    await load();
  };

  const revokeToken = async (id: string) => {
    if (!window.confirm("Revoke this agent credential? Connected agents will immediately lose access.")) return;
    const { error } = await supabase.from("agent_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", id).eq("user_id", userId);
    if (error) setMessage(error.message);
    else { setMessage("Credential revoked."); await load(); }
  };

  const decideApproval = async (approval: Approval, status: "approved" | "rejected") => {
    if (!userId) return;
    setBusy(true); setMessage("");
    const { error } = await supabase.from("agent_approvals").update({ status, decided_at: new Date().toISOString() }).eq("id", approval.id).eq("user_id", userId).eq("status", "pending");
    setBusy(false);
    if (error) setMessage(error.message);
    else { setMessage(status === "approved" ? "Approved. The agent can now call execute_approved_action." : "Request rejected."); await load(); }
  };

  const revokeOAuthGrant = async (clientId: string) => {
    if (!window.confirm("Revoke this OAuth application's access to your vault?")) return;
    const { error } = await supabase.auth.oauth.revokeGrant(clientId);
    if (error) setMessage(error.message);
    else { setMessage("OAuth access revoked."); await load(); }
  };

  const activeTokens = useMemo(() => tokens.filter((token) => !token.revoked_at), [tokens]);

  if (loading) return <main style={styles.page}><p>Loading agent settings…</p></main>;
  if (!userId) return <main style={styles.page}><section style={styles.panel}><h1>Sign in required</h1><p>Sign in to your vault before managing AI agent access.</p><Link href="/">Return to vault</Link></section></main>;

  return <main style={styles.page}>
    <header style={styles.header}>
      <div><Link href="/" style={styles.back}>← Back to vault</Link><p style={styles.eyebrow}>INTEGRATIONS / AI AGENTS</p><h1>Connect your AI agents</h1><p style={styles.muted}>Manage credentials, review sensitive actions and inspect agent activity.</p></div>
      <span style={styles.status}>{activeTokens.length} active credential{activeTokens.length === 1 ? "" : "s"}</span>
    </header>

    {message && <div role="status" style={styles.notice}>{message}</div>}

    <section style={styles.panel}>
      <h2>Create an agent credential</h2>
      <p style={styles.muted}>Each agent gets its own revocable credential with read and write access. The secret is displayed only once.</p>
      <form onSubmit={createToken} style={styles.form}>
        <label style={styles.label}>Agent name<input style={styles.input} value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required placeholder="e.g. OpenCode on my laptop"/></label>
        <button style={styles.button} disabled={busy}>{busy ? "Creating…" : "Generate credential"}</button>
      </form>
      {newToken && <div style={styles.secretBox}><strong>Copy this credential now</strong><code style={styles.secret}>{newToken}</code><button style={styles.secondary} onClick={() => void navigator.clipboard.writeText(newToken)}>Copy credential</button></div>}
    </section>

    <section style={styles.panel}>
      <h2>Connection details</h2>
      <p style={styles.muted}>Use Streamable HTTP. OpenCode, Claude Code and compatible clients can use a Bearer credential; ChatGPT should use OAuth and the consent screen. Keep all credentials in the agent's secret store, never in source control.</p>
      <label style={styles.label}>MCP endpoint<code style={styles.code}>{endpoint}</code></label>
      <div style={styles.codeBlock}><pre>{JSON.stringify({ mcpServers: { "obsidiant-vault": { type: "http", url: endpoint, headers: { Authorization: "Bearer ${OBSIDIAN_VAULT_TOKEN}" } } } }, null, 2)}</pre></div>
      <p style={styles.small}>For ChatGPT, add a custom MCP server and select OAuth. For OpenCode, Claude Code and other clients that support HTTP headers, use the bearer-token configuration above. For stdio-only clients, use an HTTP-to-stdio bridge such as mcp-remote if supported.</p>
    </section>

    <section style={styles.panel}>
      <h2>Agent credentials</h2>
      {tokens.length === 0 ? <p style={styles.muted}>No credentials created yet.</p> : <div style={styles.list}>{tokens.map((token) => <article key={token.id} style={styles.item}>
        <div><strong>{token.name}</strong><p style={styles.small}>{token.token_prefix}… · {token.scopes.join(", ")}</p><p style={styles.small}>Created {new Date(token.created_at).toLocaleString()} · {token.last_used_at ? "Last used " + new Date(token.last_used_at).toLocaleString() : "Never used"}</p></div>
        {token.revoked_at ? <span style={styles.revoked}>Revoked</span> : <button style={styles.danger} onClick={() => void revokeToken(token.id)}>Revoke</button>}
      </article>)}</div>}
    </section>


    <section style={styles.panel}>
      <h2>OAuth-connected applications</h2>
      <p style={styles.muted}>These are agents that have been authorized through Supabase OAuth. Revoke access here when you no longer use an application.</p>
      {oauthGrants.length === 0 ? <p style={styles.muted}>No OAuth applications have been authorized yet.</p> : <div style={styles.list}>{oauthGrants.map((grant) => <article key={grant.id} style={styles.item}>
        <div><strong>{grant.client_name || "OAuth application"}</strong><p style={styles.small}>{grant.scopes.join(", ")}</p><p style={styles.small}>Authorized {new Date(grant.created_at).toLocaleString()}</p></div>
        <button style={styles.danger} onClick={() => void revokeOAuthGrant(grant.client_id)}>Revoke access</button>
      </article>)}</div>}
    </section>

    <section style={styles.panel}>
      <h2>Pending approvals</h2>
      <p style={styles.muted}>Permanent deletions are never executed directly by an agent. Approve or reject them here. After approval, the agent must call execute_approved_action.</p>
      {approvals.filter((item) => item.status === "pending").length === 0 ? <p style={styles.muted}>No pending requests.</p> : <div style={styles.list}>{approvals.filter((item) => item.status === "pending").map((approval) => <article key={approval.id} style={styles.item}>
        <div><strong>{approval.action_type === "delete_note" ? "Delete note" : "Delete folder"}</strong><p style={styles.small}>{String(approval.action_payload.title || approval.action_payload.name || approval.action_payload.noteId || approval.action_payload.folderId || "")}</p><p style={styles.small}>Requested {new Date(approval.created_at).toLocaleString()} · Expires {new Date(approval.expires_at).toLocaleString()}</p></div>
        <div style={{display:"flex",gap:8}}><button style={styles.secondary} disabled={busy} onClick={() => void decideApproval(approval,"rejected")}>Reject</button><button style={styles.button} disabled={busy || new Date(approval.expires_at).getTime() < Date.now()} onClick={() => void decideApproval(approval,"approved")}>Approve</button></div>
      </article>)}</div>}
      <h3 style={{marginTop:24}}>Recent requests</h3>
      {approvals.filter((item) => item.status !== "pending").slice(0,8).map((approval) => <p key={approval.id} style={styles.small}>{approval.action_type} · {approval.status} · {new Date(approval.created_at).toLocaleString()}</p>)}
    </section>


    <section style={styles.panel}>
      <h2>Recent agent activity</h2>
      <p style={styles.muted}>A record of agent reads, searches and changes in your vault.</p>
      {activity.length === 0 ? <p style={styles.muted}>No agent activity recorded yet.</p> : <div style={styles.list}>{activity.map((entry) => <article key={entry.id} style={styles.item}>
        <div><strong>{entry.action.replaceAll("_"," ")}</strong><p style={styles.small}>{entry.target_type ? entry.target_type + " · " : ""}{entry.target_id || ""}</p></div>
        <time style={styles.small}>{new Date(entry.created_at).toLocaleString()}</time>
      </article>)}</div>}
    </section>

    <section style={styles.panel}>
      <h2>Available capabilities</h2>
      <ul style={styles.capabilities}>
        <li>Search, list and retrieve notes and complete Markdown content</li>
        <li>Create, update, append, archive and restore notes</li>
        <li>Create, rename and organize folders; move notes</li>
        <li>Explore backlinks, wiki links and the knowledge graph</li>
        <li>List private vault attachments and obtain short-lived download links</li>
        <li>Request permanent deletion with owner approval, then execute only after approval</li>
      </ul>
    </section>
  </main>;
}

const styles: Record<string, React.CSSProperties> = {
  page:{minHeight:"100vh",background:"#0c1116",color:"#e8edf0",padding:"clamp(20px,5vw,56px)",maxWidth:980,margin:"0 auto",fontFamily:"Arial,sans-serif"},
  header:{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:20,marginBottom:28,flexWrap:"wrap"},
  back:{color:"#9caf87",textDecoration:"none",fontSize:13},
  eyebrow:{fontSize:11,letterSpacing:2,color:"#9caf87",marginTop:24},
  muted:{color:"#9aa6af",lineHeight:1.6,fontSize:14},
  status:{border:"1px solid #33443a",borderRadius:30,padding:"8px 12px",fontSize:12,color:"#b5c99f"},
  panel:{background:"#121a21",border:"1px solid #26313a",borderRadius:16,padding:22,marginBottom:16},
  form:{display:"flex",gap:12,alignItems:"flex-end",flexWrap:"wrap"},
  label:{display:"grid",gap:8,fontSize:12,color:"#aab5bd",flex:"1 1 260px"},
  input:{background:"#0b1116",border:"1px solid #34414b",borderRadius:9,padding:12,color:"#e8edf0",fontSize:14},
  button:{background:"#9caf87",border:0,borderRadius:9,padding:"11px 15px",fontWeight:700,color:"#142016",cursor:"pointer"},
  secondary:{background:"transparent",border:"1px solid #42505a",borderRadius:9,padding:"9px 12px",color:"#d5dde2",cursor:"pointer"},
  danger:{background:"transparent",border:"1px solid #74484a",borderRadius:9,padding:"9px 12px",color:"#ffaaaa",cursor:"pointer"},
  notice:{background:"#1b2a23",border:"1px solid #405a47",padding:12,borderRadius:10,marginBottom:16,color:"#c8dfc1",fontSize:13},
  secretBox:{marginTop:16,display:"grid",gap:10,background:"#0a100d",border:"1px solid #4c6b4f",padding:14,borderRadius:10},
  secret:{wordBreak:"break-all",fontSize:12,color:"#c8dfc1"},
  code:{display:"block",marginTop:8,background:"#0a1015",padding:12,borderRadius:8,wordBreak:"break-all",color:"#b5c99f"},
  codeBlock:{overflowX:"auto",background:"#080d11",border:"1px solid #27333b",borderRadius:10,padding:14,fontSize:12,color:"#c5d0d6"},
  small:{fontSize:12,color:"#8e9ba4",lineHeight:1.5,margin:"5px 0"},
  list:{display:"grid",gap:10},
  item:{display:"flex",justifyContent:"space-between",alignItems:"center",gap:16,borderTop:"1px solid #27333b",paddingTop:14,flexWrap:"wrap"},
  revoked:{fontSize:12,color:"#e99b9b"},
  capabilities:{color:"#c5d0d6",lineHeight:1.9,fontSize:14,paddingLeft:20}
};
