"use client";

import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

export const expiredAdminPath = "/admin?expired=1&next=/admin/dashboard";

export class AdminSessionExpiredError extends Error {
  constructor(message: string) { super(message); this.name = "AdminSessionExpiredError"; }
}

export class AdminRequestError extends Error {
  constructor(message: string, public readonly status: number) { super(message); this.name = "AdminRequestError"; }
}

export async function requestAdminJson<T>(input: RequestInfo | URL, init?: RequestInit, beforeSend?: () => void): Promise<T> {
  init?.signal?.throwIfAborted();
  const { data: { session } } = await getSupabaseBrowserClient().auth.getSession();
  init?.signal?.throwIfAborted();
  if (!session) throw new AdminSessionExpiredError("Sign in to continue.");
  const headers = new Headers(init?.headers);
  headers.set("authorization", `Bearer ${session.access_token}`);
  beforeSend?.();
  const response = await fetch(input, { ...init, headers });
  const body = response.headers.get("content-type")?.includes("application/json")
    ? await response.json().catch(() => null)
    : null;

  if (response.status === 401) {
    throw new AdminSessionExpiredError("Your session ended.");
  }

  if (response.status === 413) {
    throw new AdminRequestError("The server rejected a request that was too large (413).", 413);
  }

  if (!response.ok) {
    throw new AdminRequestError(body?.error ?? `The request failed (${response.status}).`, response.status);
  }

  return body as T;
}
