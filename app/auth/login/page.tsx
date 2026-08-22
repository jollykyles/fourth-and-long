"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { AuthShell, authButtonClass, authInputClass } from "@/components/AuthShell";
import { IconSpinner } from "@/components/icons";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatus("loading");
    setErrorMessage("");

    const supabase = createClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });

    if (error) {
      setStatus("error");
      setErrorMessage(error.message);
      return;
    }
    router.push("/dashboard");
    router.refresh();
  }

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Log in to run your lineup."
      footer={
        <>
          No account yet?{" "}
          <Link href="/auth/signup" className="font-medium text-accent underline underline-offset-2">
            Sign up
          </Link>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email"
          className={authInputClass()}
        />
        <input
          type="password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password"
          className={authInputClass()}
        />
        {status === "error" && <p className="text-sm text-accent-x">{errorMessage}</p>}
        <button type="submit" disabled={status === "loading"} className={`${authButtonClass()} flex items-center justify-center gap-2`}>
          {status === "loading" && <IconSpinner size={14} />}
          {status === "loading" ? "Logging in…" : "Log in"}
        </button>
      </form>
    </AuthShell>
  );
}
