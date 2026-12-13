"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import Link from "next/link";
import remarkGfm from "remark-gfm";
import {
  Archive, ArrowLeft, BookOpen, Check, ChevronRight, FilePlus2,
  FileText, Folder, GitFork, Grid2X2, LogOut, Menu, Network,
  Plus, Search, Sparkles, Star, Tag, Trash2, X
} from "lucide-react";
import { getSupabase } from "@/lib/supabase";

type Note = {
  id: string; user_id: string; folder_id: string | null; title: string; content: string;
  tags: string[]; is_favorite: boolean; is_archived: boolean; created_at: string; updated_at: string;
};
type FolderRow = { id: string; user_id: string; name: string; parent_id: string | null };

const supabase = getSupabase();

function excerpt(s: string) { return s.replace(/[#>*`_\[\]!]/g, "").replace(/\s+/g, " ").trim().slice(0, 115) || "An empty page, ready for your ideas."; }
function timeAgo(s: string) {
  const d = Math.max(0, Date.now() - new Date(s).getTime());
  if (d < 60000) return "just now";
  if (d < 3600000) return Math.floor(d / 60000) + "m ago";
  if (d < 86400000) return Math.floor(d / 3600000) + "h ago";
  return Math.floor(d / 86400000) + "d ago";
}
function linksIn(content: string) { return [...content.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g)].map(m => ({ target: m[1].trim(), label: (m[2] || m[1]).trim() })); }

function parseTags(input: string) {
  return [...new Set(input.split(",").map(t => t.trim().replace(/^#/, "")).filter(Boolean))];
}

export default function Home() {
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [authMessage, setAuthMessage] = useState("");
  const [notes, setNotes] = useState<Note[]>([]);
  const [folders, setFolders] = useState<FolderRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [folderId, setFolderId] = useState("");
  const [favorite, setFavorite] = useState(false);
  const [activeView, setActiveView] = useState("home");
  const [search, setSearch] = useState("");
  const [filterFolder, setFilterFolder] = useState<string | null>(null);
  const [preview, setPreview] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState("");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [folderDialog, setFolderDialog] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedSnapshot = useRef<{ id: string; title: string; content: string; tags: string; folderId: string; favorite: boolean } | null>(null);
  const pendingSave = useRef<{ id: string; patch: Partial<Note> } | null>(null);
  const [today, setToday] = useState("");

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2600);
  }, []);

  const loadWorkspace = useCallback(async () => {
    const { data: n, error: ne } = await supabase.from("notes").select("*").order("updated_at", { ascending: false });
    const { data: f, error: fe } = await supabase.from("folders").select("*").order("name");
    if (ne || fe) { notify(ne?.message || fe?.message || "Could not load vault"); return; }
    setNotes((n || []) as Note[]);
    setFolders((f || []) as FolderRow[]);
  }, [notify]);

  useEffect(() => {
    let alive = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      setSession(data.session);
      setAuthLoading(false);
      if (data.session) loadWorkspace();
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      if (next) loadWorkspace();
      else { setNotes([]); setFolders([]); setSelectedId(null); }
    });
    return () => { alive = false; listener.subscription.unsubscribe(); };
  }, [loadWorkspace]);

  const current = notes.find(n => n.id === selectedId) || null;
  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    notes.filter(n => !n.is_archived).forEach(n => n.tags.forEach(t => counts.set(t, (counts.get(t) || 0) + 1)));
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [notes]);
  const visibleNotes = useMemo(() => notes.filter(n => {
    if (activeView === "favorites" && !n.is_favorite) return false;
    if (activeView === "archive" && !n.is_archived) return false;
    if (activeView !== "archive" && n.is_archived) return false;
    if (filterFolder && n.folder_id !== filterFolder) return false;
    if (search && !(n.title + " " + n.content + " " + n.tags.join(" ")).toLowerCase().includes(search.toLowerCase())) return false;
    if (activeView.startsWith("tag:") && !n.tags.includes(activeView.slice(4))) return false;
    return true;
  }), [notes, activeView, filterFolder, search]);

  const selectNote = (n: Note) => {
    savedSnapshot.current = { id: n.id, title: n.title, content: n.content, tags: n.tags.join(", "), folderId: n.folder_id || "", favorite: n.is_favorite };
    setSelectedId(n.id); setTitle(n.title); setContent(n.content); setTagsInput(n.tags.join(", "));
    setFolderId(n.folder_id || ""); setFavorite(n.is_favorite); setActiveView("editor"); setConfirmDelete(false);
    setMobileOpen(false);
  };

  const openTitle = (title: string) => {
    const found = notes.find(n => n.title.toLowerCase() === title.trim().toLowerCase());
    if (found) selectNote(found);
    else notify("No note titled “" + title + "” yet");
  };

  const createNote = async () => {
    if (!session?.user) return;
    const { data, error } = await supabase.from("notes").insert({
      user_id: session.user.id, title: "Untitled", content: "", folder_id: filterFolder || null, tags: []
    }).select("*").single();
    if (error) { notify(error.message); return; }
    const note = data as Note;
    setNotes(prev => [note, ...prev]); selectNote(note);
  };

  // Saves one note and reports success. The id is explicit, so a save that finishes
  // after the user switched notes still updates the note it belongs to.
  const persist = useCallback(async (patch: Partial<Note>, id: string | null) => {
    if (!id) return false;
    setSaving(true);
    const { data, error } = await supabase.from("notes").update(patch).eq("id", id).select("*").single();
    setSaving(false);
    if (error) { notify("Save failed: " + error.message); return false; }
    setNotes(prev => prev.map(n => n.id === id ? data as Note : n));
    return true;
  }, [notify]);

  // Writes an edit that is still waiting for the autosave timer.
  const flushPending = useCallback(() => {
    const pending = pendingSave.current;
    if (!pending) return;
    pendingSave.current = null;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const base = savedSnapshot.current;
    if (base && base.id === pending.id) {
      savedSnapshot.current = {
        id: pending.id,
        title: pending.patch.title ?? base.title,
        content: pending.patch.content ?? base.content,
        tags: (pending.patch.tags ?? []).join(", "),
        folderId: pending.patch.folder_id ?? "",
        favorite: pending.patch.is_favorite ?? base.favorite,
      };
    }
    void persist(pending.patch, pending.id);
  }, [persist]);

  // Runs when the open note changes and when the page unmounts. Switching notes no longer
  // discards the last edits typed within the autosave delay.
  useEffect(() => () => flushPending(), [selectedId, flushPending]);

  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") flushPending(); };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [flushPending]);

  // Read in the browser after mount, so the server-rendered and client HTML match.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setToday(new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" }).format(new Date()).toUpperCase()); }, []);

  useEffect(() => {
    const base = savedSnapshot.current;
    if (!selectedId || !session || !base || base.id !== selectedId) return;
    const nextTitle = title.trim() || "Untitled";
    const unchanged = nextTitle === base.title && content === base.content && tagsInput === base.tags
      && (folderId || "") === base.folderId && favorite === base.favorite;
    if (unchanged) { pendingSave.current = null; return; }
    pendingSave.current = {
      id: selectedId,
      patch: { title: nextTitle, content, tags: parseTags(tagsInput), folder_id: folderId || null, is_favorite: favorite },
    };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flushPending, 650);
    // Cleanup only stops this timer; the edit stays in pendingSave until it is flushed.
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [title, content, tagsInput, folderId, favorite, selectedId, session, flushPending]);

  const makeFolder = async () => {
    if (!folderName.trim() || !session?.user) return;
    const { data, error } = await supabase.from("folders").insert({ user_id: session.user.id, name: folderName.trim() }).select("*").single();
    if (error) { notify(error.message); return; }
    setFolders(prev => [...prev, data as FolderRow].sort((a, b) => a.name.localeCompare(b.name)));
    setFolderName(""); setFolderDialog(false); notify("Folder created");
  };

  const deleteNote = async () => {
    if (!selectedId) return;
    pendingSave.current = null;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const { error } = await supabase.from("notes").delete().eq("id", selectedId);
    if (error) { notify(error.message); return; }
    setNotes(prev => prev.filter(n => n.id !== selectedId)); setSelectedId(null); setActiveView("home"); setConfirmDelete(false); notify("Note deleted");
  };

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault(); setAuthBusy(true); setAuthMessage("");
    const redirectUrl = process.env.NEXT_PUBLIC_SITE_URL || window.location.origin;
    const { error } = await supabase.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: redirectUrl } });
    setAuthBusy(false);
    setAuthMessage(error ? error.message : "Magic link sent. Check your inbox to sign in.");
  };
  const signOut = async () => { flushPending(); await supabase.auth.signOut(); setSession(null); };

  const wikiLinks = current ? linksIn(content) : [];
  const backlinks = current ? notes.filter(n => n.id !== current.id && linksIn(n.content).some(l => l.target.toLowerCase() === current.title.toLowerCase())) : [];
  const graphNotes = notes.filter(n => !n.is_archived).slice(0, 200);
  const graphPositions = graphNotes.map((n, i) => {
    const angle = (i / Math.max(graphNotes.length, 1)) * Math.PI * 2;
    const radius = i === 0 ? 0 : 32 + (i % 3) * 5;
    return { n, x: 50 + Math.cos(angle) * radius, y: 50 + Math.sin(angle) * radius * .72 };
  });
  const graphEdges = graphPositions.flatMap(a => linksIn(a.n.content).map(l => {
    const b = graphPositions.find(p => p.n.title.toLowerCase() === l.target.toLowerCase());
    return b ? { x1: a.x, y1: a.y, x2: b.x, y2: b.y } : null;
  }).filter(Boolean) as {x1:number;y1:number;x2:number;y2:number}[]);

  if (authLoading) return <div className="auth-screen"><div className="auth-card"><div className="brand"><div className="brand-mark">O</div><div><div className="brand-name">Obsidian&apos;t Vault</div><div className="brand-sub">PRIVATE KNOWLEDGE SPACE</div></div></div><p>Opening your workspace…</p></div></div>;
  if (!session) return <main className="auth-screen"><form className="auth-card" onSubmit={signIn}>
    <div className="brand" style={{padding:0}}><div className="brand-mark">O</div><div><div className="brand-name">Obsidian&apos;t Vault</div><div className="brand-sub">PRIVATE KNOWLEDGE SPACE</div></div></div>
    <div className="eyebrow" style={{marginTop:32}}>YOUR IDEAS, CONNECTED</div><h1>Welcome back.</h1><p>A quiet space to think, write, and connect what matters. Sign in with a secure email link.</p>
    <label htmlFor="email" className="side-label" style={{paddingLeft:0}}>EMAIL ADDRESS</label>
    <input id="email" className="field" type="email" placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)} required />
    <button className="primary-btn auth-submit" disabled={authBusy}>{authBusy ? "Sending link…" : "Continue with email"} <ArrowLeft size={14} style={{transform:"rotate(180deg)"}}/></button>
    {authMessage && <p role="status" style={{color:authMessage.startsWith("Magic") ? "var(--accent)" : "#ff9a9a"}}>{authMessage}</p>}
    <p className="auth-note">Private by default · Your notes belong to your account</p>
  </form></main>;

  const nav = (id: string, label: string, icon: React.ReactNode, count?: number) => <button className={"nav-btn " + (activeView === id ? "active" : "")} onClick={() => { setActiveView(id); setSelectedId(null); setFilterFolder(null); setMobileOpen(false); }}>{icon}{label}{count !== undefined && <span className="nav-count">{count}</span>}</button>;

  return <div className="app-shell">
    <aside className={"sidebar " + (mobileOpen ? "open" : "")}>
      <div className="brand"><div className="brand-mark">O</div><div><div className="brand-name">Obsidian&apos;t Vault</div><div className="brand-sub">YOUR SECOND BRAIN</div></div></div>
      <div className="side-label">Workspace</div>
      {nav("home","Overview",<Grid2X2 size={15}/>,notes.filter(n=>!n.is_archived).length)}
      {nav("notes","All notes",<FileText size={15}/>,notes.filter(n=>!n.is_archived).length)}
      {nav("favorites","Favorites",<Star size={15}/>,notes.filter(n=>n.is_favorite&&!n.is_archived).length)}
      {nav("graph","Knowledge graph",<Network size={15}/>)}
      <Link className="nav-btn" href="/agents"><Sparkles size={15}/>AI Agents</Link>
      {nav("archive","Archive",<Archive size={15}/>,notes.filter(n=>n.is_archived).length)}
      <div className="side-label" style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>Folders <button className="icon-btn" style={{width:24,height:24}} onClick={()=>setFolderDialog(true)} title="New folder"><Plus size={13}/></button></div>
      <div className="folder-list">
        {folders.map(f=><button className="folder-btn" key={f.id} onClick={()=>{setFilterFolder(f.id);setActiveView("notes");setSelectedId(null);setMobileOpen(false);}}><Folder size={14}/>{f.name}<span className="nav-count">{notes.filter(n=>n.folder_id===f.id&&!n.is_archived).length}</span></button>)}
        {!folders.length && <div style={{padding:"5px 10px",fontSize:10,color:"#65717c"}}>No folders yet</div>}
      </div>
      <div className="side-label">Tags</div>
      <div style={{maxHeight:170,overflow:"auto"}}>{allTags.slice(0,10).map(([tag,count])=><button className={"folder-btn "+(activeView==="tag:"+tag?"active":"")} key={tag} onClick={()=>{setActiveView("tag:"+tag);setSelectedId(null);setFilterFolder(null);}}><Tag size={13}/>#{tag}<span className="nav-count">{count}</span></button>)}</div>
      <div className="sidebar-bottom"><div className="user-chip"><div className="avatar">{(session.user.email||"V")[0].toUpperCase()}</div><div className="user-email">{session.user.email}</div><button className="icon-btn" style={{marginLeft:"auto",width:29,height:29}} onClick={signOut} title="Sign out"><LogOut size={14}/></button></div></div>
    </aside>

    <main className="main">
      <header className="topbar">
        <div style={{display:"flex",alignItems:"center",gap:12}}><button className="icon-btn mobile-menu" onClick={()=>setMobileOpen(!mobileOpen)}><Menu size={16}/></button><div className="breadcrumb">Vault <span style={{color:"#505b66"}}>/</span> <strong>{selectedId ? "Editor" : activeView==="home"?"Overview":activeView==="graph"?"Knowledge graph":activeView==="archive"?"Archive":activeView.startsWith("tag:")?"Tag: "+activeView.slice(4):filterFolder ? folders.find(f=>f.id===filterFolder)?.name : activeView==="favorites"?"Favorites":"All notes"}</strong></div></div>
        <div className="top-actions"><div className="search-wrap"><Search size={14}/><input placeholder="Search your vault…" value={search} onChange={e=>setSearch(e.target.value)}/><span className="kbd">/</span></div>{selectedId ? <button className="primary-btn" onClick={async()=>{flushPending();const ok=await persist({title:title.trim()||"Untitled",content,tags:parseTags(tagsInput),folder_id:folderId||null,is_favorite:favorite},selectedId);if(ok)notify("Saved");}}><Check size={14}/> Save</button> : <button className="primary-btn" onClick={createNote}><Plus size={15}/> New note</button>}</div>
      </header>

      <section className="workspace">
        {selectedId && current ? <div>
          <div className="notes-page-head"><div><button className="ghost-btn" onClick={()=>{setSelectedId(null);setActiveView("notes");}}><ArrowLeft size={13}/> Back to notes</button><div className="eyebrow" style={{marginTop:18}}>NOTE EDITOR</div></div><div style={{display:"flex",gap:7,alignItems:"center"}}><span style={{fontSize:10,color:"#78848e"}}>{saving?"Saving…":"All changes saved"}</span><button className="icon-btn" onClick={()=>setFavorite(!favorite)} title="Toggle favorite"><Star size={15} fill={favorite?"var(--accent)":"none"} color={favorite?"var(--accent)":"currentColor"}/></button><button className="icon-btn" onClick={()=>setConfirmDelete(true)} title="Delete note"><Trash2 size={15}/></button></div></div>
          <div style={{display:"flex",gap:9,marginBottom:13,flexWrap:"wrap"}}>
            <select className="ghost-btn" value={folderId} onChange={e=>setFolderId(e.target.value)} style={{maxWidth:190}}><option value="">Unfiled</option>{folders.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select>
            <input className="ghost-btn" style={{minWidth:220,flex:1}} value={tagsInput} onChange={e=>setTagsInput(e.target.value)} placeholder="Tags, comma separated"/>
            <button className="ghost-btn" onClick={()=>setPreview(!preview)}>{preview?"Hide preview":"Show preview"}</button>
            {current.is_archived ? <button className="ghost-btn" onClick={()=>void persist({is_archived:false},selectedId)}><Archive size={13}/> Restore</button> : <button className="ghost-btn" onClick={()=>void persist({is_archived:true},selectedId)}><Archive size={13}/> Archive</button>}
          </div>
          <div className="editor-layout" style={{gridTemplateColumns:preview?"minmax(0,1fr) minmax(0,1fr)":"minmax(0,1fr)"}}>
            <div className="editor-pane"><div className="editor-head"><FileText size={17} color="var(--accent)"/><input className="title-input" value={title} onChange={e=>setTitle(e.target.value)} placeholder="Untitled note"/></div><textarea className="editor-body" value={content} onChange={e=>setContent(e.target.value)} placeholder="Start writing… Markdown and [[Wiki Links]] are supported." spellCheck={false}/><div className="editor-footer"><span>MARKDOWN · AUTOSAVE</span><span>{content.trim()?content.trim().split(/\s+/).length:0} WORDS · {content.length} CHARS</span></div></div>
            {preview && <div className="preview-pane"><div className="panel-head"><div><div className="panel-title">Live preview</div><div className="panel-hint">Rendered Markdown</div></div><BookOpen size={15} color="#82916d"/></div><div className="preview-content"><ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={(url) => (url.startsWith("wiki:") ? url : defaultUrlTransform(url))} components={{a:({href,children})=>href?.startsWith("wiki:") ? <a href="#" onClick={(e)=>{e.preventDefault();openTitle(decodeURIComponent(href.slice(5)));}}>{children}</a> : <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>}}>{content.replace(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g,(_m,target,label)=>"["+(label||target).trim()+"](wiki:"+encodeURIComponent(target.trim())+")")}</ReactMarkdown></div></div>}
          </div>
          <div className="content-grid" style={{marginTop:15}}><div className="panel"><div className="panel-head"><div><div className="panel-title">Backlinks</div><div className="panel-hint">Notes that link to this idea</div></div><GitFork size={15} color="#899b73"/></div>{backlinks.length?backlinks.map(n=><div className="note-row" key={n.id} onClick={()=>selectNote(n)}><FileText size={15}/><div className="note-row-main"><div className="note-title">{n.title}</div><div className="note-excerpt">{excerpt(n.content)}</div></div></div>):<div className="empty">No backlinks yet. Link to this note with <code>[[{current.title}]]</code>.</div>}</div><div className="panel"><div className="panel-head"><div className="panel-title">Outgoing links</div><span className="nav-count">{wikiLinks.length}</span></div>{wikiLinks.length?wikiLinks.map((l,i)=><button className="folder-btn" key={i} onClick={()=>openTitle(l.target)}><GitFork size={13}/>{l.label}<ChevronRight size={13} style={{marginLeft:"auto"}}/></button>):<div className="empty">No linked notes in this page.</div>}</div></div>
          {confirmDelete && <div className="toast" style={{right:22,bottom:70}}>Delete this note permanently? <button className="ghost-btn" onClick={()=>setConfirmDelete(false)}>Cancel</button> <button className="ghost-btn" style={{color:"#ff9999"}} onClick={deleteNote}>Delete</button></div>}
        </div> : activeView==="graph" ? <div><div className="welcome-row"><div><div className="eyebrow">SEE THE CONNECTIONS</div><h1>Knowledge graph</h1><p className="subtitle">Explore how your notes connect through [[Wiki Links]].</p></div></div><div className="graph-area"><svg className="graph-lines" viewBox="0 0 100 100" preserveAspectRatio="none">{graphEdges.map((e,i)=><line key={i} x1={e.x1} y1={e.y1} x2={e.x2} y2={e.y2} stroke="#52683d" strokeWidth=".25" opacity=".9" />)}</svg>{graphPositions.map(({n,x,y})=><button key={n.id} className="graph-node" style={{left:x+"%",top:y+"%"}} onClick={()=>selectNote(n)}>{n.title}</button>)}{!graphNotes.length&&<div className="empty">Create notes to see your knowledge graph.</div>}</div></div>
        : activeView==="home" ? <div>
          <div className="welcome-row"><div><div className="eyebrow">{today ? today + " · " : ""}YOUR PRIVATE SPACE</div><h1>Good to see you.</h1><p className="subtitle">A little progress, one connected idea at a time.</p></div><button className="primary-btn" onClick={createNote}><FilePlus2 size={15}/> Create a note</button></div>
          <div className="stats"><div className="stat-card"><div className="stat-label">Total notes</div><div className="stat-value">{notes.filter(n=>!n.is_archived).length}</div><div className="stat-foot">Across your workspace</div></div><div className="stat-card"><div className="stat-label">Folders</div><div className="stat-value">{folders.length}</div><div className="stat-foot">Organized collections</div></div><div className="stat-card"><div className="stat-label">Connections</div><div className="stat-value">{notes.filter(n=>!n.is_archived).reduce((sum,n)=>sum+linksIn(n.content).length,0)}</div><div className="stat-foot">Wiki links between ideas</div></div></div>
          <div className="content-grid"><div className="panel"><div className="panel-head"><div><div className="panel-title">Recently edited</div><div className="panel-hint">Pick up where you left off</div></div><button className="ghost-btn" onClick={()=>setActiveView("notes")}>View all <ChevronRight size={12}/></button></div><div className="note-list">{notes.filter(n=>!n.is_archived).slice(0,6).map(n=><div className="note-row" key={n.id} onClick={()=>selectNote(n)}><div className="note-icon"><FileText size={16}/></div><div className="note-row-main"><div className="note-title">{n.title}</div><div className="note-excerpt">{excerpt(n.content)}</div><div>{n.tags.slice(0,3).map(t=><span className="tag" key={t}>#{t}</span>)}</div></div><div className="note-meta">{timeAgo(n.updated_at)}</div></div>)}{!notes.filter(n=>!n.is_archived).length&&<div className="empty"><strong>Your vault is ready.</strong>Create a note to capture your first idea.</div>}</div></div>
            <div className="panel"><div className="panel-head"><div><div className="panel-title">Your tags</div><div className="panel-hint">Themes across your notes</div></div><Tag size={15} color="#91a878"/></div><div className="tag-cloud">{allTags.slice(0,8).map(([t,c])=><button className="tag-item" key={t} onClick={()=>{setActiveView("tag:"+t);setSelectedId(null);}}><span>#{t}</span><span className="nav-count">{c} notes</span></button>)}{!allTags.length&&<div className="empty">Tags you add to notes will appear here.</div>}</div></div></div>
        </div> : <div>
          <div className="notes-page-head"><div><div className="eyebrow">YOUR KNOWLEDGE LIBRARY</div><h1>{activeView==="archive"?"Archived notes":activeView==="favorites"?"Favorites":activeView.startsWith("tag:")?"#"+activeView.slice(4):filterFolder?folders.find(f=>f.id===filterFolder)?.name:"All notes"}</h1><p className="subtitle">{visibleNotes.length} {visibleNotes.length===1?"note":"notes"} in this view</p></div><button className="primary-btn" onClick={createNote}><Plus size={14}/> New note</button></div>
          <div className="notes-page-grid">{visibleNotes.map(n=><article className="note-card" key={n.id} onClick={()=>selectNote(n)}><div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}><FileText size={16} color="var(--accent)"/>{n.is_favorite&&<Star size={13} color="var(--accent)" fill="var(--accent)"/>}</div><h3>{n.title}</h3><p>{excerpt(n.content)}</p><div className="card-bottom"><div>{n.tags.slice(0,2).map(t=><span className="tag" key={t}>#{t}</span>)}</div><span className="note-meta">{timeAgo(n.updated_at)}</span></div></article>)}{!visibleNotes.length&&<div className="empty" style={{gridColumn:"1/-1"}}><strong>No notes found.</strong>Try another search or create a new note.</div>}</div>
        </div>}
      </section>
    </main>
    {folderDialog && <div style={{position:"fixed",inset:0,background:"#0009",display:"grid",placeItems:"center",zIndex:30,padding:20}}><form className="auth-card" onSubmit={e=>{e.preventDefault();void makeFolder();}}><div style={{display:"flex",justifyContent:"space-between"}}><strong style={{fontFamily:"Manrope"}}>Create a folder</strong><button type="button" className="icon-btn" onClick={()=>setFolderDialog(false)}><X size={15}/></button></div><input className="field" value={folderName} onChange={e=>setFolderName(e.target.value)} placeholder="e.g. Research, Projects" autoFocus/><button className="primary-btn auth-submit">Create folder</button></form></div>}
    {toast&&<div className="toast">{toast}</div>}
  </div>;
}
