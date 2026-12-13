/* eslint-disable @typescript-eslint/no-explicit-any -- MCP SDK callback types are not exported; tool arguments are validated by zod schemas at registration. */
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import { getAgentAdminClient, getAgentDataClient, recordAgentActivity, requireAgentScope, verifyAgentToken, type AgentIdentity } from "@/lib/agent-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ToolContext = { http?: { authInfo?: { extra?: Record<string, unknown> } } };

function identityFrom(context: ToolContext): AgentIdentity {
  const value = context.http?.authInfo?.extra?.agentIdentity;
  if (!value || typeof value !== "object") throw new Error("Agent identity is missing.");
  return value as AgentIdentity;
}

function authRequiredResult() {
  const resource = process.env.MCP_RESOURCE_URL;
  const metadataUrl = resource ? new URL("/.well-known/oauth-protected-resource", resource).toString() : "/.well-known/oauth-protected-resource";
  return {
    isError: true,
    content: [{ type: "text" as const, text: "Connect an authorized AI agent credential to access this private vault." }],
    _meta: { "mcp/www_authenticate": 'Bearer resource_metadata="' + metadataUrl + '"' },
  };
}

function registerProtectedTool(server: any, name: string, config: any, callback: (args: any, context: any) => Promise<any>) {
  server.registerTool(name, config, async (args: any, context: any) => {
    if (!context.http?.authInfo?.extra?.agentIdentity) return authRequiredResult();
    return callback(args, context);
  });
}

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function parseWikiLinks(content: string) {
  return [...content.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g)]
    .map((match) => ({ target: match[1].trim(), label: (match[2] || match[1]).trim() }));
}

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (char) => "\\" + char);
}

function withoutContent<T extends { content?: unknown }>(note: T): Omit<T, "content"> {
  const copy: Partial<T> = { ...note };
  delete copy.content;
  return copy as Omit<T, "content">;
}

// Returns an open (unexpired) pending approval for this target, expiring stale ones first.
async function findPendingApproval(service: ReturnType<typeof getAgentAdminClient>, userId: string, actionType: string, targetId: string) {
  await service.from("agent_approvals").update({ status: "expired" }).eq("user_id", userId).eq("status", "pending").lte("expires_at", new Date().toISOString());
  const field = actionType === "delete_note" ? "noteId" : "folderId";
  const { data, error } = await service.from("agent_approvals").select("id,status,expires_at").eq("user_id", userId).eq("action_type", actionType).eq("status", "pending").eq(`action_payload->>${field}`, targetId).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function ensureFolder(admin: ReturnType<typeof getAgentDataClient>, userId: string, folderId: string | null) {
  if (!folderId) return;
  const { data, error } = await admin.from("folders").select("id").eq("id", folderId).eq("user_id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Folder not found in this user's vault.");
}

const authMeta = { _meta: { securitySchemes: [{ type: "oauth2", scopes: ["openid", "email", "profile"] }] } };

const handler = createMcpHandler((server) => {
  const registerTool = (name: string, config: any, callback: (args: any, context: any) => Promise<any>) => registerProtectedTool(server, name, config, callback);
  registerTool("get_vault_profile", {
    title: "Get connected vault profile",
    description: "Return a stable, minimal identity for the currently connected private vault. Useful when an AI client has multiple vault connections.",
    ...authMeta,
    _meta: { ...authMeta._meta, "openai/profile": true },
    inputSchema: z.object({}),
  }, async (_args, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    await recordAgentActivity(identity, "get_vault_profile");
    return result({ id: identity.user_id, name: "Obsidian't Vault", authMethod: identity.auth_method });
  });

  registerTool("get_vault_overview", {
    title: "Get vault overview",
    description: "Return a structured overview of the authenticated user's notes, folders, tags, connections and recent updates. Never includes other users' data.",
    ...authMeta,
    inputSchema: z.object({}),
  }, async (_args, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    const admin = getAgentDataClient(identity);
    const [{ data: notes, error: noteError }, { data: folders, error: folderError }] = await Promise.all([
      admin.from("notes").select("id,title,tags,is_favorite,is_archived,updated_at,content,folder_id").eq("user_id", identity.user_id).order("updated_at", { ascending: false }).limit(500),
      admin.from("folders").select("id,name,parent_id,created_at").eq("user_id", identity.user_id).order("name"),
    ]);
    if (noteError || folderError) throw new Error(noteError?.message || folderError?.message);
    const allNotes = notes || [];
    const active = allNotes.filter((note) => !note.is_archived);
    const tagCounts = new Map<string, number>();
    for (const note of active) for (const tag of note.tags || []) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    await recordAgentActivity(identity, "get_vault_overview");
    return result({
      noteCount: active.length,
      archivedCount: allNotes.length - active.length,
      folderCount: folders?.length || 0,
      wikiLinkCount: active.reduce((sum, note) => sum + parseWikiLinks(note.content || "").length, 0),
      tags: [...tagCounts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count),
      folders: folders || [],
      recentNotes: active.slice(0, 12).map(({ content, ...note }) => ({ ...note, excerpt: (content || "").replace(/\s+/g, " ").slice(0, 180) })),
      truncated: allNotes.length === 500,
    });
  });

  registerTool("search_notes", {
    title: "Search vault notes",
    description: "Full-text search over note titles and Markdown content (case-insensitive, word-based). Use the tag filter to match tags.",
    ...authMeta,
    inputSchema: z.object({
      query: z.string().trim().max(300).optional(),
      tag: z.string().trim().max(80).optional(),
      folderId: z.string().uuid().optional(),
      includeArchived: z.boolean().default(false),
      limit: z.number().int().min(1).max(100).default(25),
    }),
  }, async ({ query, tag, folderId, includeArchived, limit }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    const admin = getAgentDataClient(identity);
    let request = admin.from("notes").select("id,title,content,tags,folder_id,is_favorite,is_archived,created_at,updated_at").eq("user_id", identity.user_id).order("updated_at", { ascending: false }).limit(limit);
    if (folderId) request = request.eq("folder_id", folderId);
    if (!includeArchived) request = request.eq("is_archived", false);
    if (tag) request = request.contains("tags", [tag]);
    if (query?.trim()) request = request.textSearch("search_vector", query.trim(), { type: "websearch", config: "simple" });
    const { data, error } = await request;
    if (error) throw new Error(error.message);
    const found = data || [];
    await recordAgentActivity(identity, "search_notes", undefined, undefined, { query, tag, resultCount: found.length });
    return result({ count: found.length, notes: found });
  });

  registerTool("list_notes", {
    title: "List notes",
    description: "List the authenticated user's notes with optional folder, tag and archive filters.",
    ...authMeta,
    inputSchema: z.object({ folderId: z.string().uuid().optional(), tag: z.string().optional(), includeArchived: z.boolean().default(false), limit: z.number().int().min(1).max(100).default(50) }),
  }, async ({ folderId, tag, includeArchived, limit }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    const admin = getAgentDataClient(identity);
    let request = admin.from("notes").select("id,title,tags,folder_id,is_favorite,is_archived,created_at,updated_at").eq("user_id", identity.user_id).order("updated_at", { ascending: false }).limit(limit);
    if (folderId) request = request.eq("folder_id", folderId);
    if (!includeArchived) request = request.eq("is_archived", false);
    if (tag) request = request.contains("tags", [tag]);
    const { data, error } = await request;
    if (error) throw new Error(error.message);
    await recordAgentActivity(identity, "list_notes", undefined, undefined, { count: data?.length || 0 });
    return result({ count: data?.length || 0, notes: data || [] });
  });

  registerTool("get_note", {
    title: "Get note",
    description: "Retrieve a complete note by its UUID or exact title, including Markdown content, tags and folder metadata.",
    ...authMeta,
    inputSchema: z.object({ noteId: z.string().uuid().optional(), title: z.string().trim().min(1).max(200).optional() }).refine((v) => Boolean(v.noteId || v.title), "Provide noteId or title."),
  }, async ({ noteId, title }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    const admin = getAgentDataClient(identity);
    let request = admin.from("notes").select("*").eq("user_id", identity.user_id);
    request = noteId ? request.eq("id", noteId) : request.ilike("title", escapeLike(title!));
    const { data, error } = await request.order("updated_at", { ascending: false }).limit(2);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) return result({ found: false });
    if (data.length > 1) throw new Error("More than one note has this title. Use noteId instead.");
    const note = data[0];
    await recordAgentActivity(identity, "get_note", "note", note.id);
    return result({ found: true, note });
  });

  registerTool("create_note", {
    title: "Create note",
    description: "Create a Markdown note in the authenticated user's vault.",
    ...authMeta,
    inputSchema: z.object({ title: z.string().trim().min(1).max(200), content: z.string().max(200000).default(""), tags: z.array(z.string().trim().min(1).max(40)).max(30).default([]), folderId: z.string().uuid().nullable().optional() }),
  }, async ({ title, content, tags, folderId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    await ensureFolder(admin, identity.user_id, folderId || null);
    const { data, error } = await admin.from("notes").insert({ user_id: identity.user_id, title, content, tags: [...new Set(tags)], folder_id: folderId || null }).select("*").single();
    if (error) throw new Error(error.message);
    await recordAgentActivity(identity, "create_note", "note", data.id, { title });
    return result({ created: true, note: data });
  });

  registerTool("update_note", {
    title: "Update note",
    description: "Update a note's title, Markdown content, tags, folder, favorite or archive state. Only supplied fields are changed.",
    ...authMeta,
    inputSchema: z.object({
      noteId: z.string().uuid(),
      title: z.string().trim().min(1).max(200).optional(),
      content: z.string().max(200000).optional(),
      tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
      folderId: z.string().uuid().nullable().optional(),
      isFavorite: z.boolean().optional(),
      isArchived: z.boolean().optional(),
    }).refine((v) => Object.keys(v).length > 1, "Provide at least one field to update."),
  }, async ({ noteId, ...input }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    if (input.folderId !== undefined) await ensureFolder(admin, identity.user_id, input.folderId);
    const patch: Record<string, unknown> = {};
    if (input.title !== undefined) patch.title = input.title;
    if (input.content !== undefined) patch.content = input.content;
    if (input.tags !== undefined) patch.tags = [...new Set(input.tags)];
    if (input.folderId !== undefined) patch.folder_id = input.folderId;
    if (input.isFavorite !== undefined) patch.is_favorite = input.isFavorite;
    if (input.isArchived !== undefined) patch.is_archived = input.isArchived;
    const { data, error } = await admin.from("notes").update(patch).eq("id", noteId).eq("user_id", identity.user_id).select("*").maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error("Note not found in this user's vault.");
    await recordAgentActivity(identity, "update_note", "note", noteId, { fields: Object.keys(patch) });
    return result({ updated: true, note: data });
  });

  registerTool("append_to_note", {
    title: "Append to note",
    description: "Append Markdown text to the end of an existing note without replacing its current content.",
    ...authMeta,
    inputSchema: z.object({ noteId: z.string().uuid(), content: z.string().min(1).max(50000), separator: z.string().max(20).default("\n\n") }),
  }, async ({ noteId, content, separator }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    for (let attempt = 0; attempt < 3; attempt++) {
      const { data: current, error: readError } = await admin.from("notes").select("content,updated_at").eq("id", noteId).eq("user_id", identity.user_id).maybeSingle();
      if (readError || !current) throw new Error(readError?.message || "Note not found in this user's vault.");
      const nextContent = (current.content || "") + separator + content;
      if (nextContent.length > 200000) throw new Error("Appending would exceed the 200000-character note limit.");
      // Compare-and-set: the write only applies if nobody changed the note since it was read.
      const { data, error } = await admin.from("notes").update({ content: nextContent }).eq("id", noteId).eq("user_id", identity.user_id).eq("updated_at", current.updated_at).select("*").maybeSingle();
      if (error) throw new Error(error.message);
      if (data) {
        await recordAgentActivity(identity, "append_to_note", "note", noteId, { appendedCharacters: content.length });
        return result({ updated: true, note: data });
      }
    }
    throw new Error("The note changed while appending. Try again.");
  });

  registerTool("archive_note", {
    title: "Archive note",
    description: "Move a note into the archive. This can be reversed with restore_note.",
    ...authMeta,
    inputSchema: z.object({ noteId: z.string().uuid() }),
  }, async ({ noteId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    const { data, error } = await admin.from("notes").update({ is_archived: true }).eq("id", noteId).eq("user_id", identity.user_id).select("id,title,is_archived").maybeSingle();
    if (error || !data) throw new Error(error?.message || "Note not found in this user's vault.");
    await recordAgentActivity(identity, "archive_note", "note", noteId);
    return result({ archived: true, note: data });
  });

  registerTool("restore_note", {
    title: "Restore note",
    description: "Restore an archived note to the active vault.",
    ...authMeta,
    inputSchema: z.object({ noteId: z.string().uuid() }),
  }, async ({ noteId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    const { data, error } = await admin.from("notes").update({ is_archived: false }).eq("id", noteId).eq("user_id", identity.user_id).select("id,title,is_archived").maybeSingle();
    if (error || !data) throw new Error(error?.message || "Note not found in this user's vault.");
    await recordAgentActivity(identity, "restore_note", "note", noteId);
    return result({ restored: true, note: data });
  });

  registerTool("create_folder", {
    title: "Create folder",
    description: "Create a folder or nested folder in the authenticated user's vault.",
    ...authMeta,
    inputSchema: z.object({ name: z.string().trim().min(1).max(80), parentId: z.string().uuid().nullable().optional() }),
  }, async ({ name, parentId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    await ensureFolder(admin, identity.user_id, parentId || null);
    const { data, error } = await admin.from("folders").insert({ user_id: identity.user_id, name, parent_id: parentId || null }).select("*").single();
    if (error) throw new Error(error.message);
    await recordAgentActivity(identity, "create_folder", "folder", data.id, { name });
    return result({ created: true, folder: data });
  });

  registerTool("rename_folder", {
    title: "Rename folder",
    description: "Rename a folder owned by the authenticated user.",
    ...authMeta,
    inputSchema: z.object({ folderId: z.string().uuid(), name: z.string().trim().min(1).max(80) }),
  }, async ({ folderId, name }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    const { data, error } = await admin.from("folders").update({ name }).eq("id", folderId).eq("user_id", identity.user_id).select("*").maybeSingle();
    if (error || !data) throw new Error(error?.message || "Folder not found in this user's vault.");
    await recordAgentActivity(identity, "rename_folder", "folder", folderId, { name });
    return result({ updated: true, folder: data });
  });

  registerTool("move_note", {
    title: "Move note",
    description: "Move a note into one of the authenticated user's folders, or to the unfiled root.",
    ...authMeta,
    inputSchema: z.object({ noteId: z.string().uuid(), folderId: z.string().uuid().nullable() }),
  }, async ({ noteId, folderId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    await ensureFolder(admin, identity.user_id, folderId);
    const { data, error } = await admin.from("notes").update({ folder_id: folderId }).eq("id", noteId).eq("user_id", identity.user_id).select("id,title,folder_id").maybeSingle();
    if (error || !data) throw new Error(error?.message || "Note not found in this user's vault.");
    await recordAgentActivity(identity, "move_note", "note", noteId, { folderId });
    return result({ moved: true, note: data });
  });

  registerTool("move_folder", {
    title: "Move folder",
    description: "Move a folder under another folder or to the vault root. Prevents moving a folder into itself or one of its descendants.",
    ...authMeta,
    inputSchema: z.object({ folderId: z.string().uuid(), parentId: z.string().uuid().nullable() }),
  }, async ({ folderId, parentId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    if (parentId) {
      await ensureFolder(admin, identity.user_id, parentId);
      let cursor: string | null = parentId;
      const visited = new Set<string>();
      while (cursor) {
        if (cursor === folderId) throw new Error("Cannot move a folder inside itself or one of its descendants.");
        if (visited.has(cursor)) throw new Error("Folder hierarchy contains a cycle.");
        visited.add(cursor);
        const parentLookup = await admin.from("folders").select("parent_id").eq("id", cursor).eq("user_id", identity.user_id).maybeSingle();
        if (parentLookup.error) throw new Error(parentLookup.error.message);
        const nextParentId: string | null = parentLookup.data?.parent_id ?? null;
        cursor = nextParentId;
      }
    }
    const { data, error } = await admin.from("folders").update({ parent_id: parentId }).eq("id", folderId).eq("user_id", identity.user_id).select("*").maybeSingle();
    if (error || !data) throw new Error(error?.message || "Folder not found in this user's vault.");
    await recordAgentActivity(identity, "move_folder", "folder", folderId, { parentId });
    return result({ moved: true, folder: data });
  });

  registerTool("list_tags", {
    title: "List tags",
    description: "List all tags in the authenticated user's vault with note counts.",
    ...authMeta,
    inputSchema: z.object({ includeArchived: z.boolean().default(false) }),
  }, async ({ includeArchived }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    const admin = getAgentDataClient(identity);
    let request = admin.from("notes").select("tags,is_archived").eq("user_id", identity.user_id).limit(2000);
    if (!includeArchived) request = request.eq("is_archived", false);
    const { data, error } = await request;
    if (error) throw new Error(error.message);
    const counts = new Map<string, number>();
    for (const note of data || []) for (const tag of note.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
    const tags = [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);
    await recordAgentActivity(identity, "list_tags", undefined, undefined, { count: tags.length });
    return result({ count: tags.length, tags, truncated: (data || []).length === 2000 });
  });

  registerTool("get_backlinks", {
    title: "Get note backlinks",
    description: "Find all notes in the user's vault that link to a target note using [[Wiki Links]].",
    ...authMeta,
    inputSchema: z.object({ noteId: z.string().uuid() }),
  }, async ({ noteId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    const admin = getAgentDataClient(identity);
    const { data: target, error: targetError } = await admin.from("notes").select("id,title").eq("id", noteId).eq("user_id", identity.user_id).maybeSingle();
    if (targetError || !target) throw new Error(targetError?.message || "Note not found.");
    const { data: notes, error } = await admin.from("notes").select("id,title,content,is_archived").eq("user_id", identity.user_id).limit(1000);
    if (error) throw new Error(error.message);
    const backlinks = (notes || []).filter((note) => note.id !== noteId && parseWikiLinks(note.content || "").some((link) => link.target.toLowerCase() === target.title.toLowerCase()));
    await recordAgentActivity(identity, "get_backlinks", "note", noteId, { count: backlinks.length });
    return result({ note: target, count: backlinks.length, backlinks, truncated: (notes || []).length === 1000 });
  });

  registerTool("get_knowledge_graph", {
    title: "Get knowledge graph",
    description: "Return the user's note nodes and resolved/unresolved [[Wiki Links]] edges for graph analysis.",
    ...authMeta,
    inputSchema: z.object({ includeArchived: z.boolean().default(false), limit: z.number().int().min(1).max(500).default(300) }),
  }, async ({ includeArchived, limit }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    const admin = getAgentDataClient(identity);
    let request = admin.from("notes").select("id,title,content,tags,is_archived,folder_id").eq("user_id", identity.user_id).order("updated_at", { ascending: false }).limit(2000);
    if (!includeArchived) request = request.eq("is_archived", false);
    const { data, error } = await request;
    if (error) throw new Error(error.message);
    const all = data || [];
    // Links resolve against every note, so a link is never reported unresolved because its target fell outside the node limit.
    const byTitle = new Map(all.map((note) => [note.title.toLowerCase(), note.id]));
    const nodes = all.slice(0, limit);
    const edges = nodes.flatMap((note) => parseWikiLinks(note.content || "").map((link) => ({ source: note.id, target: byTitle.get(link.target.toLowerCase()) || null, targetTitle: link.target, label: link.label, resolved: byTitle.has(link.target.toLowerCase()) })));
    await recordAgentActivity(identity, "get_knowledge_graph", undefined, undefined, { nodes: nodes.length, edges: edges.length });
    return result({ nodes: nodes.map(withoutContent), edges, truncated: all.length === 2000 });
  });

  registerTool("list_attachments", {
    title: "List vault attachments",
    description: "List files in the authenticated user's private vault-attachments storage folder.",
    ...authMeta,
    inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(50) }),
  }, async ({ limit }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    const admin = getAgentDataClient(identity);
    const { data, error } = await admin.storage.from("vault-attachments").list(identity.user_id, { limit, sortBy: { column: "created_at", order: "desc" } });
    if (error) throw new Error(error.message);
    await recordAgentActivity(identity, "list_attachments", "storage");
    return result({ count: data?.length || 0, files: data || [] });
  });

  registerTool("get_attachment_url", {
    title: "Get attachment URL",
    description: "Create a short-lived signed download URL for a private attachment owned by the authenticated user. Use list_attachments first to discover file names.",
    ...authMeta,
    inputSchema: z.object({ fileName: z.string().trim().min(1).max(500) }),
  }, async ({ fileName }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    if (fileName.includes("..") || fileName.startsWith("/") || fileName.includes("\\")) throw new Error("Invalid attachment path.");
    const admin = getAgentDataClient(identity);
    const objectPath = identity.user_id + "/" + fileName;
    const { data, error } = await admin.storage.from("vault-attachments").createSignedUrl(objectPath, 120);
    if (error || !data?.signedUrl) throw new Error(error?.message || "Attachment not found.");
    await recordAgentActivity(identity, "get_attachment_url", "storage", fileName);
    return result({ fileName, signedUrl: data.signedUrl, expiresInSeconds: 120 });
  });

  registerTool("request_delete_note", {
    title: "Request note deletion",
    description: "Queue a permanent note deletion for explicit approval in the vault's AI Agents page. The agent cannot execute this destructive action directly.",
    ...authMeta,
    inputSchema: z.object({ noteId: z.string().uuid() }),
  }, async ({ noteId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    const service = getAgentAdminClient();
    const { data: note, error: noteError } = await admin.from("notes").select("id,title").eq("id", noteId).eq("user_id", identity.user_id).maybeSingle();
    if (noteError || !note) throw new Error(noteError?.message || "Note not found.");
    const existingNote = await findPendingApproval(service, identity.user_id, "delete_note", noteId);
    if (existingNote) return result({ approvalRequired: true, approvalId: existingNote.id, status: existingNote.status, expiresAt: existingNote.expires_at, message: "A deletion request for this note is already waiting for approval in the AI Agents page." });
    const { data, error } = await service.from("agent_approvals").insert({ user_id: identity.user_id, agent_token_id: identity.id, action_type: "delete_note", action_payload: { noteId, title: note.title } }).select("id,status,expires_at").single();
    if (error) throw new Error(error.message);
    await recordAgentActivity(identity, "request_delete_note", "note", noteId, { approvalId: data.id });
    return result({ approvalRequired: true, approvalId: data.id, status: data.status, expiresAt: data.expires_at, message: "Open Vault → AI Agents → Pending approvals to approve or reject this deletion." });
  });

  registerTool("request_delete_folder", {
    title: "Request folder deletion",
    description: "Queue a folder deletion for explicit approval in the vault's AI Agents page. Folder deletion is refused if it contains notes or child folders.",
    ...authMeta,
    inputSchema: z.object({ folderId: z.string().uuid() }),
  }, async ({ folderId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    const service = getAgentAdminClient();
    const { data: folder, error: folderError } = await admin.from("folders").select("id,name").eq("id", folderId).eq("user_id", identity.user_id).maybeSingle();
    if (folderError || !folder) throw new Error(folderError?.message || "Folder not found.");
    const [{ count: noteCount, error: noteCountError }, { count: childCount, error: childCountError }] = await Promise.all([
      admin.from("notes").select("id", { count: "exact", head: true }).eq("user_id", identity.user_id).eq("folder_id", folderId),
      admin.from("folders").select("id", { count: "exact", head: true }).eq("user_id", identity.user_id).eq("parent_id", folderId),
    ]);
    if (noteCountError || childCountError) throw new Error(noteCountError?.message || childCountError?.message || "Could not verify folder contents.");
    if ((noteCount || 0) > 0 || (childCount || 0) > 0) throw new Error("Folder is not empty. Move its notes and child folders before requesting deletion.");
    const existingFolder = await findPendingApproval(service, identity.user_id, "delete_folder", folderId);
    if (existingFolder) return result({ approvalRequired: true, approvalId: existingFolder.id, status: existingFolder.status, expiresAt: existingFolder.expires_at, message: "A deletion request for this folder is already waiting for approval in the AI Agents page." });
    const { data, error } = await service.from("agent_approvals").insert({ user_id: identity.user_id, agent_token_id: identity.id, action_type: "delete_folder", action_payload: { folderId, name: folder.name } }).select("id,status,expires_at").single();
    if (error) throw new Error(error.message);
    await recordAgentActivity(identity, "request_delete_folder", "folder", folderId, { approvalId: data.id });
    return result({ approvalRequired: true, approvalId: data.id, status: data.status, expiresAt: data.expires_at, message: "Open Vault → AI Agents → Pending approvals to approve or reject this deletion." });
  });

  registerTool("execute_approved_action", {
    title: "Execute approved action",
    description: "Execute a destructive action only after the vault owner has approved it in the AI Agents dashboard. Rechecks ownership, expiry and folder emptiness before execution.",
    ...authMeta,
    inputSchema: z.object({ approvalId: z.string().uuid() }),
  }, async ({ approvalId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:write");
    const admin = getAgentDataClient(identity);
    const service = getAgentAdminClient();
    const { data: approval, error: approvalError } = await service.from("agent_approvals").select("*").eq("id", approvalId).eq("user_id", identity.user_id).maybeSingle();
    if (approvalError || !approval) throw new Error(approvalError?.message || "Approval not found.");
    if (approval.status !== "approved") throw new Error("This action has not been approved by the vault owner.");
    if (new Date(approval.expires_at).getTime() < Date.now()) {
      await service.from("agent_approvals").update({ status: "expired" }).eq("id", approvalId).eq("user_id", identity.user_id);
      throw new Error("Approval expired.");
    }
    // Claim the approval first: only one call can move it from "approved" to "executed",
    // so concurrent calls cannot both run the deletion.
    const { data: claimed, error: claimError } = await service.from("agent_approvals").update({ status: "executed", decided_at: new Date().toISOString() }).eq("id", approvalId).eq("user_id", identity.user_id).eq("status", "approved").select("id").maybeSingle();
    if (claimError || !claimed) throw new Error("This approval was already used.");
    const payload = approval.action_payload as Record<string, string>;
    try {
      if (approval.action_type === "delete_note") {
        const { data: deleted, error } = await admin.from("notes").delete().eq("id", payload.noteId).eq("user_id", identity.user_id).select("id").maybeSingle();
        if (error || !deleted) throw new Error(error?.message || "Note no longer exists in this user's vault.");
      } else if (approval.action_type === "delete_folder") {
        const [{ count: noteCount, error: noteCountError }, { count: childCount, error: childCountError }] = await Promise.all([
          admin.from("notes").select("id", { count: "exact", head: true }).eq("user_id", identity.user_id).eq("folder_id", payload.folderId),
          admin.from("folders").select("id", { count: "exact", head: true }).eq("user_id", identity.user_id).eq("parent_id", payload.folderId),
        ]);
        if (noteCountError || childCountError) throw new Error(noteCountError?.message || childCountError?.message || "Could not verify folder contents.");
        if ((noteCount || 0) > 0 || (childCount || 0) > 0) throw new Error("Folder is no longer empty; move its notes and child folders before deleting.");
        const { data: deleted, error } = await admin.from("folders").delete().eq("id", payload.folderId).eq("user_id", identity.user_id).select("id").maybeSingle();
        if (error || !deleted) throw new Error(error?.message || "Folder no longer exists in this user's vault.");
      } else {
        throw new Error("Unsupported approved action.");
      }
    } catch (error) {
      // Return the approval to "approved" so the owner can retry once the cause is fixed.
      await service.from("agent_approvals").update({ status: "approved" }).eq("id", approvalId).eq("user_id", identity.user_id).eq("status", "executed");
      throw error;
    }
    await recordAgentActivity(identity, "execute_approved_action", approval.action_type, approvalId);
    return result({ executed: true, approvalId, actionType: approval.action_type });
  });

  registerTool("get_approval_status", {
    title: "Get approval status",
    description: "Check whether a requested destructive action has been approved, rejected, executed or expired by the vault owner.",
    ...authMeta,
    inputSchema: z.object({ approvalId: z.string().uuid() }),
  }, async ({ approvalId }, context) => {
    const identity = identityFrom(context as ToolContext);
    requireAgentScope(identity, "vault:read");
    const admin = getAgentDataClient(identity);
    const { data, error } = await admin.from("agent_approvals").select("id,action_type,status,created_at,decided_at,expires_at").eq("id", approvalId).eq("user_id", identity.user_id).maybeSingle();
    if (error || !data) throw new Error(error?.message || "Approval not found.");
    return result(data);
  });
}, {
  serverInfo: { name: "obsidiant-vault", version: "0.1.0" },
});

const authHandler = withMcpAuth(handler, async (_request, bearerToken) => {
  try {
    const identity = await verifyAgentToken(bearerToken);
    if (!identity) return undefined;
    return {
      token: bearerToken!,
      clientId: identity.client_id || identity.id || identity.name,
      scopes: identity.scopes,
      extra: { userId: identity.user_id, agentIdentity: identity },
    };
  } catch {
    return undefined;
  }
}, {
  required: true,
  resourceMetadataPath: "/.well-known/oauth-protected-resource",
});

async function withCors(request: Request) {
  const response = await authHandler(request);
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID");
  headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, MCP-Session-Id");
  headers.set("Access-Control-Max-Age", "86400");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export const GET = withCors;
export const POST = withCors;
export const DELETE = withCors;
export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID",
      "Access-Control-Max-Age": "86400",
    },
  });
}
