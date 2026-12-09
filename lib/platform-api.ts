import "server-only";

import { createClient, type User } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";

export type PlatformContext = {
  user: User;
  // Platform tables are introduced by the additive migration in this branch.
  // The repository's generated Database type predates them, so keep this
  // boundary untyped until generated types are refreshed after migration.
  supabase: any;
};

export function platformJson(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export function platformError(code: string, message: string, status: number, requestId?: string) {
  return platformJson({ error: { code, message, ...(requestId ? { requestId } : {}) } }, status);
}

export async function requirePlatformUser(request: NextRequest): Promise<PlatformContext> {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new PlatformAuthError("Authentication is required.", 401);

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Supabase client configuration is missing.");

  const token = match[1];
  const supabase = createClient(url, key, {
    global: { headers: { Authorization: "Bearer " + token } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) throw new PlatformAuthError("The access token is invalid or expired.", 401);
  return { user: data.user, supabase };
}

export class PlatformAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = "PlatformAuthError";
    this.status = status;
  }
}

export function handlePlatformError(error: unknown, requestId?: string) {
  if (error instanceof PlatformAuthError) {
    return platformError(error.status === 401 ? "unauthorized" : "forbidden", error.message, error.status, requestId);
  }
  return platformError("internal_error", "The platform request could not be completed.", 500, requestId);
}

export function getRequestId(request: NextRequest) {
  return request.headers.get("x-request-id")?.slice(0, 128) || crypto.randomUUID();
}
