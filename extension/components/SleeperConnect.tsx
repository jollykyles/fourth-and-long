import { useEffect, useState } from "react";
import { callBackground } from "@/lib/messages";
import { sleeperLeagueStorage, type ConnectedSleeperLeague } from "@/lib/leagueStorage";
import type { SleeperLeague, SleeperUser, SleeperRoster } from "@/lib/sleeperApi";

interface RosterOption {
  rosterId: number;
  teamName: string;
}

// Popup-only flow (not injected into sleeper.com) — Sleeper's API needs no
// auth, so there's no reason this has to happen on their site. Mirrors the
// web app's own connect flow (paste league ID, pick your roster).
export function SleeperConnect() {
  const [connected, setConnected] = useState<ConnectedSleeperLeague | null | undefined>(undefined);
  const [leagueId, setLeagueId] = useState("");
  const [leagueName, setLeagueName] = useState<string | null>(null);
  const [season, setSeason] = useState<string | null>(null);
  const [rosters, setRosters] = useState<RosterOption[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    sleeperLeagueStorage.getValue().then(setConnected);
  }, []);

  async function findLeague() {
    if (!leagueId.trim()) return;
    setStatus("loading");
    setErrorMessage("");
    try {
      const [league, users, rostersData] = await Promise.all([
        callBackground<SleeperLeague>({ type: "sleeper:getLeague", leagueId: leagueId.trim() }),
        callBackground<SleeperUser[]>({ type: "sleeper:getLeagueUsers", leagueId: leagueId.trim() }),
        callBackground<SleeperRoster[]>({ type: "sleeper:getLeagueRosters", leagueId: leagueId.trim() }),
      ]);
      const usersById = new Map(users.map((u) => [u.user_id, u]));
      setLeagueName(league.name);
      setSeason(league.season);
      setRosters(
        rostersData.map((r) => {
          const owner = r.owner_id ? usersById.get(r.owner_id) : null;
          return {
            rosterId: r.roster_id,
            teamName: owner?.metadata?.team_name || owner?.display_name || `Roster ${r.roster_id}`,
          };
        })
      );
      setStatus("idle");
    } catch (err) {
      setStatus("error");
      setErrorMessage(err instanceof Error ? err.message : "Couldn't find that league.");
    }
  }

  async function chooseRoster(rosterId: number) {
    const league: ConnectedSleeperLeague = {
      leagueId: leagueId.trim(),
      rosterId,
      leagueName: leagueName ?? "Sleeper league",
      season: season ?? "",
    };
    await sleeperLeagueStorage.setValue(league);
    setConnected(league);
  }

  async function disconnect() {
    // removeValue(), not setValue(null) — see ExtensionAccountMenu.tsx's
    // identical fix: setValue(null) was confirmed live to leave the old
    // stored value untouched. Local state below still gets cleared either
    // way, but that masked this from ever being noticed here — reopening
    // the popup after a "disconnect" would silently bring the old league
    // right back.
    await sleeperLeagueStorage.removeValue();
    setConnected(null);
    setLeagueName(null);
    setRosters([]);
    setLeagueId("");
  }

  if (connected === undefined) return null;

  if (connected) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span>
          Sleeper: <span style={{ color: "var(--accent-o)" }}>{connected.leagueName}</span>
        </span>
        <button
          onClick={disconnect}
          style={{ background: "none", border: "none", color: "var(--chalk-dim)", fontSize: 11, cursor: "pointer" }}
        >
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: "flex", gap: 6 }}>
        <input
          value={leagueId}
          onChange={(e) => setLeagueId(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && findLeague()}
          placeholder="Sleeper league ID"
          style={{
            flex: 1,
            minWidth: 0,
            padding: "6px 8px",
            borderRadius: 6,
            border: "1px solid var(--wire)",
            background: "var(--board-raised)",
            color: "var(--chalk)",
            font: "12px var(--font-body)",
          }}
        />
        <button
          onClick={findLeague}
          disabled={status === "loading"}
          style={{
            padding: "6px 10px",
            borderRadius: 6,
            border: "none",
            background: "var(--accent-o)",
            color: "var(--board)",
            font: "700 12px var(--font-body)",
            cursor: "pointer",
          }}
        >
          {status === "loading" ? "…" : "Find"}
        </button>
      </div>

      {status === "error" && <p style={{ color: "var(--accent-x)", fontSize: 12 }}>{errorMessage}</p>}

      {rosters.length > 0 && (
        <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          {rosters.map((r) => (
            <li key={r.rosterId}>
              <button
                onClick={() => chooseRoster(r.rosterId)}
                style={{
                  width: "100%",
                  textAlign: "left",
                  padding: "6px 8px",
                  borderRadius: 6,
                  border: "1px solid var(--wire)",
                  background: "transparent",
                  color: "var(--chalk)",
                  font: "12px var(--font-body)",
                  cursor: "pointer",
                }}
              >
                {r.teamName}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
