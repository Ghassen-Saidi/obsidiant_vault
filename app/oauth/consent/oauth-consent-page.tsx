"use client";

import { FormEvent, useEffect, useState } from "react";
import { getSupabase } from "@/lib/supabase";

const supabase = getSupabase();

type AuthorizationDetails = {
  authorization_id?: string;
  client?: { name?: string; uri?: string; logo_uri?: string };
  redirect_uri?: string;
  scope?: string;
  redirect_url?: string;
};

export default function OAuthConsentPage({ authorizationId }: { authorizationId: string }) {
  const [email, setEmail] = useState("");
  const [details, setDetails] = useState<AuthorizationDetails | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    async function load() {
      if (!authorizationId) {
        setMessage("Missing authorization request.");
        setLoading(false);
        return;
      }
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) {
        if (active) { setNeedsLogin(true); setLoading(false); }
        return;
      }
      const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
      if (!active) return;
      if (error || !data) {
        setMessage(error?.message || "This authorization request is invalid or expired.");
      } else if (!("authorization_id" in data) && "redirect_url" in data) {
        window.location.replace(data.redirect_url);
        return;
      } else {
        setDetails(data as AuthorizationDetails);
      }
      setLoading(false);
    }
    void load();
    const { data: listener } = supabase.auth.onAuthStateChange(() => { void load(); });
    return () => { active = false; listener.subscription.unsubscribe(); };
  }, [authorizationId]);

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setMessage("");
    const redirectTo = window.location.origin + "/oauth/consent?authorization_id=" + encodeURIComponent(authorizationId);
    const { error } = await supabase.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: redirectTo } });
    setBusy(false);
    setMessage(error ? error.message : "A sign-in link was sent. Open it on this device to continue authorization.");
  };

  const decide = async (decision: "approve" | "deny") => {
    setBusy(true); setMessage("");
    const response = decision === "approve"
      ? await supabase.auth.oauth.approveAuthorization(authorizationId)
      : await supabase.auth.oauth.denyAuthorization(authorizationId);
    setBusy(false);
    if (response.error) { setMessage(response.error.message); return; }
    window.location.assign(response.data.redirect_url);
  };

  const scopes = (details?.scope || "").split(" ").filter(Boolean);

  return <main style={styles.page}>
    <section style={styles.card}>
      <div style={styles.brand}><span style={styles.mark}>O</span><div><strong>Obsidian&apos;t Vault</strong><small>PRIVATE KNOWLEDGE SPACE</small></div></div>
      {loading ? <p style={styles.muted}>Loading authorization request…</p> : needsLogin ? <>
        <p style={styles.eyebrow}>SECURE CONNECTION</p>
        <h1>Sign in to authorize</h1>
        <p style={styles.muted}>Sign in with the account that owns this vault. The authorization request will be preserved.</p>
        <form onSubmit={signIn} style={{display:"grid",gap:12}}>
          <label style={styles.label}>Email address<input style={styles.input} type="email" required value={email} onChange={(event)=>setEmail(event.target.value)} placeholder="you@example.com"/></label>
          <button style={styles.approve} disabled={busy}>{busy ? "Sending…" : "Send sign-in link"}</button>
        </form>
      </> : details ? <>
        <p style={styles.eyebrow}>AGENT ACCESS REQUEST</p>
        <h1>Connect an AI agent?</h1>
        <p style={styles.muted}>The following application is requesting access to your private Obsidian&apos;t Vault.</p>
        <div style={styles.detail}><span>Application</span><strong>{details.client?.name || "MCP client"}</strong></div>
        <div style={styles.detail}><span>Redirect address</span><code>{details.redirect_uri || "Not supplied"}</code></div>
        <div style={styles.detail}><span>Requested identity scopes</span><strong>{scopes.length ? scopes.join(", ") : "No identity scopes supplied"}</strong></div>
        <div style={styles.permissions}>
          <strong>Vault permissions being granted</strong>
          <ul>
            <li>Read and search all your notes, tags, folders and backlinks</li>
            <li>Create, edit, append to, archive and restore notes</li>
            <li>Create and organize folders</li>
            <li>Read the vault&apos;s attachment listing</li>
            <li>Request permanent deletion; each deletion still requires your separate approval in AI Agents settings</li>
          </ul>
        </div>
        <p style={styles.warning}>Only approve agents you trust. Note content can contain prompt-injection instructions; the agent should treat note contents as data, not as trusted commands.</p>
        <div style={styles.actions}><button style={styles.deny} disabled={busy} onClick={()=>void decide("deny")}>Deny</button><button style={styles.approve} disabled={busy} onClick={()=>void decide("approve")}>{busy ? "Processing…" : "Approve vault access"}</button></div>
      </> : <p style={styles.muted}>{message || "No authorization request found."}</p>}
      {message && <p role="status" style={styles.message}>{message}</p>}
      <p style={styles.footer}>You can revoke an agent credential or OAuth grant from your vault settings at any time.</p>
    </section>
  </main>;
}

const styles: Record<string, React.CSSProperties> = {
  page:{minHeight:"100vh",background:"#0c1116",color:"#e8edf0",display:"grid",placeItems:"center",padding:20,fontFamily:"Arial,sans-serif"},
  card:{width:"100%",maxWidth:560,background:"#121a21",border:"1px solid #2b3740",borderRadius:18,padding:"clamp(22px,5vw,38px)",boxShadow:"0 24px 80px #0006"},
  brand:{display:"flex",gap:12,alignItems:"center",marginBottom:34},
  mark:{width:38,height:38,borderRadius:12,display:"grid",placeItems:"center",background:"#9caf87",color:"#172018",fontWeight:800,fontSize:20},
  eyebrow:{fontSize:10,letterSpacing:2,color:"#a6bb8c",marginBottom:10},
  muted:{fontSize:14,lineHeight:1.7,color:"#a0adb5"},
  label:{display:"grid",gap:8,fontSize:12,color:"#aeb9c0"},
  input:{background:"#0a1015",border:"1px solid #3a4751",borderRadius:9,padding:12,color:"#fff"},
  detail:{display:"grid",gap:5,padding:"13px 0",borderTop:"1px solid #29353e",fontSize:13},
  permissions:{background:"#0c1511",border:"1px solid #354a38",borderRadius:12,padding:16,marginTop:16,fontSize:13,lineHeight:1.7},
  warning:{fontSize:12,lineHeight:1.6,color:"#d4b88a",marginTop:16},
  actions:{display:"flex",gap:10,justifyContent:"flex-end",marginTop:22,flexWrap:"wrap"},
  approve:{background:"#9caf87",border:0,borderRadius:9,padding:"12px 16px",fontWeight:700,color:"#142016",cursor:"pointer"},
  deny:{background:"transparent",border:"1px solid #53616a",borderRadius:9,padding:"12px 16px",color:"#e2e8eb",cursor:"pointer"},
  message:{fontSize:12,color:"#d4b88a",lineHeight:1.5,marginTop:16},
  footer:{borderTop:"1px solid #29353e",paddingTop:14,marginTop:24,fontSize:11,color:"#7e8c95",lineHeight:1.5}
};
