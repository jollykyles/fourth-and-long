import { useEffect, useState } from "react";
import { callBackground } from "@/lib/messages";
import type { MyLeague } from "@/lib/backendApi";

// Shows what's already connected via the web app (mainly ESPN today — it
// doesn't need a separate extension-side connect step) with a direct link
// to the real page the panel activates on. Without this there was no way
// to tell where to actually go to see anything happen.
export function MyLeagues() {
  const [leagues, setLeagues] = useState<MyLeague[] | "loading" | "error">("loading");

  useEffect(() => {
    callBackground<{ leagues: MyLeague[] }>({ type: "backend:myLeagues" })
      .then((data) => setLeagues(data.leagues))
      .catch(() => setLeagues("error"));
  }, []);

  if (leagues === "loading") {
    return <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading your leagues…</p>;
  }

  if (leagues === "error") {
    return <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>Couldn&apos;t load your leagues.</p>;
  }

  const espnLeagues = leagues.filter((l) => l.platform === "espn");

  if (espnLeagues.length === 0) {
    return null;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 11, color: "var(--chalk-dim)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
        Go see it in action
      </span>
      {espnLeagues.map((l) => (
        <a
          key={l.id}
          href={`https://fantasy.espn.com/football/team?leagueId=${l.espn_league_id}&teamId=${l.espn_team_id}`}
          target="_blank"
          rel="noreferrer"
          style={{
            display: "block",
            padding: "8px 10px",
            borderRadius: 6,
            border: "1px solid var(--wire)",
            color: "var(--chalk)",
            fontSize: 12,
            textDecoration: "none",
          }}
        >
          Open {l.league_name.trim()} on ESPN ({l.season}) →
        </a>
      ))}
    </div>
  );
}
