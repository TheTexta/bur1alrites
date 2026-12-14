"use client";

import { ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { requestAdminJson } from "./dashboard/admin-api";
import { Action, Field, Notice } from "@/lib/shared-cms/react";

export function LoginForm({ destination, initialMessage }: { destination: string; initialMessage: string }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState(initialMessage);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    let active = true;
    requestAdminJson<{ ok: true }>("/api/admin/me")
      .then(() => { if (active) router.replace(destination); })
      .catch(() => {});
    return () => { active = false; };
  }, [destination, router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setMessage("");

    try {
      const supabase = getSupabaseBrowserClient();
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) throw error;
      try {
        await requestAdminJson<{ ok: true }>("/api/admin/me");
      } catch (adminError) {
        await supabase.auth.signOut();
        throw adminError;
      }
      router.replace(destination);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to sign in.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="cms-stack" aria-busy={pending}>
      <Field label="Email">
        <input
          id="admin-email"
          autoComplete="username"
          required
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={pending}
        />
      </Field>
      <Field label="Password">
        <input
          id="admin-password"
          autoComplete="current-password"
          required
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={pending}
        />
      </Field>
      {message ? <Notice error>{message}</Notice> : null}
      <Action
        type="submit"
        tone="primary"
        disabled={pending}
        aria-busy={pending}
        aria-disabled={pending}
      >
        {pending ? "Checking..." : "Continue"}
        <ArrowRight aria-hidden="true" size={18} />
      </Action>
    </form>
  );
}
