import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

import { getSupabaseUrl } from "./config";
import { projectAccess } from "../shared-cms/access";

function serviceRoleKey() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Missing required Supabase env var: SUPABASE_SERVICE_ROLE_KEY");
  return key;
}

export function getSupabaseAdminClient() {
  return createClient(getSupabaseUrl(), serviceRoleKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function requirePortfolioAdmin(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) {
    return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  }

  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) {
    return NextResponse.json({ error: "Supabase sign-in is not configured." }, { status: 503 });
  }
  // This client carries only the caller's JWT. Membership must never be queried
  // with the service role, which bypasses the shared membership boundaries.
  const userClient = createClient(getSupabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data.user) {
    return NextResponse.json({ error: "Your session ended. Sign in again." }, { status: 401 });
  }
  const allowed = await projectAccess(
    "bur1alrites",
    process.env.CMS_ACCESS_MODE,
    data.user.app_metadata?.bur1alrites_admin === true,
    () => userClient.rpc("cms_has_access", { p_project: "bur1alrites" }),
  );
  if (!allowed) {
    return NextResponse.json({ error: "This account cannot manage the portfolio." }, { status: 403 });
  }
  return null;
}
