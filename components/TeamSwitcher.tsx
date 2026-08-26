"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";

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

  return (
    <div className="flex items-center gap-1.5">
      {leagues.map((league) => (
        <TeamAvatar
          key={league.id}
          league={league}
          active={league.id === activeLeagueId}
          onClick={() => router.push(`/dashboard?leagueId=${league.id}`)}
        />
      ))}
    </div>
  );
}

function TeamAvatar({ league, active, onClick }: { league: SwitcherLeague; active: boolean; onClick: () => void }) {
  const [imgFailed, setImgFailed] = useState(false);
  const displayName = league.team_name ?? league.league_name;
  const initial = displayName.trim().charAt(0).toUpperCase() || "?";
  const tooltip = league.team_name
    ? `${league.team_name} — ${league.league_name} (${league.platform === "espn" ? "ESPN" : "Sleeper"})`
    : `${league.league_name} (${league.platform === "espn" ? "ESPN" : "Sleeper"})`;

  return (
    <div className="group relative">
      <button
        onClick={onClick}
        aria-label={tooltip}
        className={`flex h-8 w-8 items-center justify-center overflow-hidden rounded-full border-2 bg-board-raised transition-transform hover:scale-110 ${
          active ? "border-accent" : "border-wire"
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
      <div className="pointer-events-none absolute right-0 top-[calc(100%+6px)] z-50 whitespace-nowrap rounded-card border border-wire bg-board-raised px-2.5 py-1.5 text-xs text-chalk opacity-0 shadow-lg transition-opacity group-hover:opacity-100">
        {tooltip}
      </div>
    </div>
  );
}
