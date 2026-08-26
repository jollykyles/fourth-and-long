"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { IconChevron } from "@/components/icons";

// Persistent top-right account control for every signed-in (app) page — see
// app/(app)/layout.tsx, the one place this renders from. Kept deliberately
// small (log out, jump to /account, jump to /admin) rather than trying to
// hold every account action inline in the dropdown itself; anything that
// needs a real form (password change, billing) lives on /account instead.
export function AccountMenu({ email, isAdmin }: { email: string; isAdmin: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [open]);

  async function handleSignOut() {
    setSigningOut(true);
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/auth/login");
    router.refresh();
  }

  const initial = email.trim().charAt(0).toUpperCase() || "?";

  return (
    <div ref={containerRef} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 rounded-full border border-wire bg-board-raised/50 py-1 pl-1 pr-2.5 text-sm text-chalk transition-colors hover:border-wire-strong"
      >
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent text-xs font-bold text-board-deep">
          {initial}
        </span>
        <IconChevron size={12} direction={open ? "up" : "down"} className="text-chalk-dim" />
      </button>

      {open && (
        <div className="absolute right-0 top-[calc(100%+8px)] z-50 w-64 rounded-card-lg border border-wire bg-board-raised shadow-lg">
          <div className="truncate border-b border-wire px-4 py-3 text-xs text-chalk-dim">{email}</div>
          <div className="flex flex-col p-1.5">
            <Link
              href="/account"
              onClick={() => setOpen(false)}
              className="rounded-card px-2.5 py-2 text-sm text-chalk transition-colors hover:bg-board"
            >
              Account settings
            </Link>
            {isAdmin && (
              <Link
                href="/admin"
                onClick={() => setOpen(false)}
                className="rounded-card px-2.5 py-2 text-sm text-chalk transition-colors hover:bg-board"
              >
                Admin panel
              </Link>
            )}
            <button
              onClick={handleSignOut}
              disabled={signingOut}
              className="rounded-card px-2.5 py-2 text-left text-sm text-accent-x transition-colors hover:bg-board disabled:opacity-50"
            >
              {signingOut ? "Logging out…" : "Log out"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
