"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { IconClose } from "@/components/icons";

interface SwitcherLeague {
  id: string;
  platform: "sleeper" | "espn";
  league_name: string;
  season: string;
  team_name: string | null;
  team_logo_url: string | null;
}

// App-wide team switcher, next to "+ New team" in app/(app)/layout.tsx —
// one circular team logo per connected team, real ESPN artwork (teams[].logo
// off the same mTeam response already fetched for the roster, confirmed
// live) rather than a text dropdown. Sleeper leagues have no equivalent
// logo field in this codebase yet, so they fall back to an initial — same
// fallback a team_logo_url that 404s or hasn't synced yet gets, via the
// <img onError> below.
//
// Independent fetch rather than sharing dashboard/page.tsx's own
// useLeagues() — this renders on every (app) page (including ones that
// never mount the dashboard at all), so it can't depend on that page's
// internal state existing.
export function TeamSwitcher() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [leagues, setLeagues] = useState<SwitcherLeague[] | null>(null);

  useEffect(() => {
    fetch("/api/leagues", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => setLeagues(data.leagues ?? []))
      .catch(() => setLeagues([]));
  }, []);

  if (!leagues || leagues.length === 0) return null;

  const activeLeagueId = pathname === "/dashboard" ? (searchParams.get("leagueId") ?? leagues[0]?.id) : null;

  function handleRemoved(removedId: string) {
    const remaining = leagues!.filter((l) => l.id !== removedId);
    setLeagues(remaining);
    // Removing the team currently on screen needs somewhere real to land —
    // the next remaining one, or back to a teamless dashboard (its own
    // empty state already handles zero leagues) if that was the last one.
    if (removedId === activeLeagueId) {
      router.push(remaining[0] ? `/dashboard?leagueId=${remaining[0].id}` : "/dashboard");
    }
  }

  return (
    <div className="flex items-center gap-2.5">
      {leagues.map((league) => (
        <TeamAvatar
          key={league.id}
          league={league}
          active={league.id === activeLeagueId}
          onClick={() => router.push(`/dashboard?leagueId=${league.id}`)}
          onRemoved={() => handleRemoved(league.id)}
        />
      ))}
    </div>
  );
}

function TeamAvatar({
  league,
  active,
  onClick,
  onRemoved,
}: {
  league: SwitcherLeague;
  active: boolean;
  onClick: () => void;
  onRemoved: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const displayName = league.team_name ?? league.league_name;
  const initial = displayName.trim().charAt(0).toUpperCase() || "?";
  const platformLabel = league.platform === "espn" ? "ESPN" : "Sleeper";
  const tooltip = league.team_name ? `${league.team_name} — ${league.league_name} (${platformLabel})` : `${league.league_name} (${platformLabel})`;

  async function handleRemove() {
    setRemoving(true);
    try {
      const res = await fetch(`/api/leagues/${league.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      onRemoved();
    } catch {
      setRemoving(false);
      setConfirming(false);
    }
  }

  return (
    <div className="group relative">
      <button
        onClick={onClick}
        aria-label={tooltip}
        className={`relative flex items-center justify-center overflow-hidden rounded-full bg-board-raised transition-all ${
          active
            ? "h-9 w-9 border-2 border-accent shadow-[0_0_0_3px_var(--accent-o-dim),0_0_12px_1px_var(--accent-o-glow)]"
            : "h-8 w-8 border-2 border-wire hover:scale-110 hover:border-wire-strong"
        }`}
      >
        {league.team_logo_url && !imgFailed ? (
          // eslint-disable-next-line @next/next/no-img-element -- real, arbitrary ESPN CDN URLs, not a local/optimizable asset
          <img
            src={league.team_logo_url}
            alt=""
            className="h-full w-full object-cover"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <span className="text-xs font-bold text-chalk-dim">{initial}</span>
        )}
      </button>
      {/* "You are here" pointer — a solid dot beneath the active avatar,
          on top of the subtler bigger-size/ring/glow treatment above,
          since the user's own read of the first version was that the
          active team wasn't obvious enough at a glance. */}
      {active && (
        <span className="absolute -bottom-1.5 left-1/2 h-1.5 w-1.5 -translate-x-1/2 rounded-full bg-accent" aria-hidden />
      )}

      <button
        onClick={(e) => {
          e.stopPropagation();
          setConfirming(true);
        }}
        aria-label={`Remove ${displayName}`}
        className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-wire bg-board text-chalk-dim opacity-0 transition-opacity hover:border-accent-x hover:text-accent-x group-hover:opacity-100"
      >
        <IconClose size={9} />
      </button>

      <div
        className={`absolute right-0 top-[calc(100%+6px)] z-50 whitespace-nowrap rounded-card border border-wire bg-board-raised shadow-lg transition-opacity ${
          confirming ? "opacity-100" : "pointer-events-none opacity-0 group-hover:opacity-100"
        }`}
      >
        {confirming ? (
          <div className="flex flex-col gap-2 p-3">
            <p className="text-xs text-chalk">
              Remove <span className="font-bold">{displayName}</span>? You can reconnect it later.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirming(false)}
                disabled={removing}
                className="rounded-full px-2.5 py-1 text-xs font-medium text-chalk-dim transition-colors hover:text-chalk"
              >
                Cancel
              </button>
              <button
                onClick={handleRemove}
                disabled={removing}
                className="rounded-full bg-accent-x px-2.5 py-1 text-xs font-bold text-chalk disabled:opacity-50"
              >
                {removing ? "Removing…" : "Remove"}
              </button>
            </div>
          </div>
        ) : (
          <div className="px-2.5 py-1.5 text-xs text-chalk">{tooltip}</div>
        )}
      </div>
    </div>
  );
}
