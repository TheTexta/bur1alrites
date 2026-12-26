"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

export function AdminHeader({ busy, beginSignOut, releaseSignOut }: {
  busy: boolean;
  beginSignOut: () => boolean;
  releaseSignOut: () => void;
}) {
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState("");

  async function logout() {
    if (busy || loggingOut || !beginSignOut()) return;

    setLoggingOut(true);
    setError("");
    try {
      const { error: signOutError } = await getSupabaseBrowserClient().auth.signOut();
      if (signOutError) throw signOutError;
      router.replace("/admin");
      router.refresh();
    } catch (logoutError) {
      releaseSignOut();
      setError(logoutError instanceof Error ? logoutError.message : "Could not sign out.");
      setLoggingOut(false);
    }
  }

  return (
    <div className="clip-account">
      <button type="button" title="Sign out" disabled={loggingOut || busy} onClick={logout}>
        <span>{loggingOut ? "Signing out…" : "Sign out"}</span>
      </button>
      {error ? <p role="alert" className="cms-error">{error}</p> : null}
    </div>
  );
}
