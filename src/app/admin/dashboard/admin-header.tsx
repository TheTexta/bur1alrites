"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

export function AdminHeader({ hasUnsavedChanges, busy = false }: { hasUnsavedChanges: boolean; busy?: boolean }) {
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState("");

  async function logout() {
    if (busy) return;
    if (hasUnsavedChanges && !window.confirm("Discard unsaved edits and same-page upload retry state, and sign out?")) return;

    setLoggingOut(true);
    setError("");
    try {
      const { error: signOutError } = await getSupabaseBrowserClient().auth.signOut();
      if (signOutError) throw signOutError;
      router.replace("/admin");
      router.refresh();
    } catch (logoutError) {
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
