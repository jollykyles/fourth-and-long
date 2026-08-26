import { useEffect, useRef, useState } from "react";
import { WEB_APP_URL } from "@/lib/config";
import { authStorage } from "@/lib/authStorage";
import { IconChevron } from "@/components/icons";

// The extension-panel equivalent of the web app's AccountMenu.tsx — same
// two actions (jump to account settings, log out), same "small control in
// the header" placement, so the panel reads as a real extension of the web
// app's account model rather than a separate product with its own rules.
// Logging out just clears authStorage; Sidebar.tsx watches that value and
// falls back to the sign-in gate on its own, no extra plumbing needed here.
export function ExtensionAccountMenu({ email }: { email: string }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [open]);

  const initial = email.trim().charAt(0).toUpperCase() || "?";

  return (
    <div ref={containerRef} style={{ position: "relative" }}>
      <button
        onClick={() => setOpen((o) => !o)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "4px 8px 4px 4px",
          borderRadius: 999,
          border: "1px solid var(--wire)",
          background: "var(--board-raised)",
          cursor: "pointer",
        }}
      >
        <span
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 20,
            height: 20,
            borderRadius: "50%",
            background: "var(--accent-o)",
            color: "var(--board-deep)",
            fontSize: 10,
            fontWeight: 800,
          }}
        >
          {initial}
        </span>
        <IconChevron size={10} direction={open ? "up" : "down"} />
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            right: 0,
            top: "calc(100% + 8px)",
            zIndex: 1,
            width: 200,
            borderRadius: 8,
            border: "1px solid var(--wire)",
            background: "var(--board-raised)",
            boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
          }}
        >
          <div
            style={{
              padding: "10px 12px",
              borderBottom: "1px solid var(--wire)",
              fontSize: 11,
              color: "var(--chalk-dim)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {email}
          </div>
          <div style={{ display: "flex", flexDirection: "column", padding: 6 }}>
            <a
              href={`${WEB_APP_URL}/account`}
              target="_blank"
              rel="noreferrer"
              onClick={() => setOpen(false)}
              style={{
                padding: "7px 8px",
                borderRadius: 6,
                fontSize: 12,
                color: "var(--chalk)",
                textDecoration: "none",
              }}
            >
              Account settings
            </a>
            <button
              onClick={() => {
                setOpen(false);
                // removeValue(), not setValue(null) — confirmed via live
                // testing that setValue(null) silently left the stored
                // token untouched (Sidebar.tsx's watch() never fired, so
                // the panel stayed in the signed-in state after "logging
                // out"). removeValue() maps to the real
                // chrome.storage.local.remove() and reliably triggers the
                // watcher, same as a genuine value change does.
                authStorage.removeValue().catch((err) => console.error("4th & Long: sign-out failed", err));
              }}
              style={{
                padding: "7px 8px",
                borderRadius: 6,
                border: "none",
                background: "none",
                textAlign: "left",
                fontSize: 12,
                color: "var(--accent-x)",
                cursor: "pointer",
              }}
            >
              Log out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
