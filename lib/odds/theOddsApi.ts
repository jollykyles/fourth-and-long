import "server-only";

// the-odds-api.com's free "Starter" tier: 500 credits/month, cost =
// [markets requested] x [regional equivalents] (confirmed via their docs).
// Passing `bookmakers=draftkings` instead of `regions` pins the odds to a
// single, consistent source (also what the user was originally trying to
// scrape off ESPN's player cards) and — confirmed — still only counts as
// 1 regional equivalent (up to 10 bookmakers = 1 region), same cost as
// `regions=us` would have been. markets=spreads,totals -> 2 credits/call.
const ODDS_API_BASE = "https://api.the-odds-api.com/v4/sports/americanfootball_nfl/odds";

interface OddsApiOutcome {
  name: string;
  price: number;
  point?: number;
}

interface OddsApiMarket {
  key: "spreads" | "totals";
  outcomes: OddsApiOutcome[];
}

interface OddsApiBookmaker {
  key: string;
  markets: OddsApiMarket[];
}

interface OddsApiGame {
  id: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers: OddsApiBookmaker[];
}

export interface GameOdds {
  homeTeam: string;
  awayTeam: string;
  // Used to pick the soonest game when a team appears more than once in
  // one response — see refreshOdds.ts's dedup step.
  commenceTime: string;
  // This team's own spread — negative means favored. Null if DraftKings
  // hasn't posted a line yet (common for games more than ~a week out).
  homeSpread: number | null;
  awaySpread: number | null;
  total: number | null;
}

// Confirmed via the-odds-api.com's own docs: this is the full, real
// response shape for GET /v4/sports/{sport}/odds — an array of games,
// each with a `bookmakers` array (one entry per requested bookmaker),
// each bookmaker carrying its own `markets` array. Since we request only
// `bookmakers=draftkings`, each game has at most one bookmaker entry.
export async function fetchNflOdds(apiKey: string): Promise<GameOdds[]> {
  const url = `${ODDS_API_BASE}?apiKey=${encodeURIComponent(apiKey)}&bookmakers=draftkings&markets=spreads,totals&oddsFormat=american`;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`The Odds API request failed: ${res.status} ${await res.text()}`);
  }
  const games = (await res.json()) as OddsApiGame[];

  return games.map((game) => {
    const dk = game.bookmakers.find((b) => b.key === "draftkings");
    const spreadsMarket = dk?.markets.find((m) => m.key === "spreads");
    const totalsMarket = dk?.markets.find((m) => m.key === "totals");

    const homeOutcome = spreadsMarket?.outcomes.find((o) => o.name === game.home_team);
    const awayOutcome = spreadsMarket?.outcomes.find((o) => o.name === game.away_team);
    const totalOutcome = totalsMarket?.outcomes[0];

    return {
      homeTeam: game.home_team,
      awayTeam: game.away_team,
      commenceTime: game.commence_time,
      homeSpread: homeOutcome?.point ?? null,
      awaySpread: awayOutcome?.point ?? null,
      total: totalOutcome?.point ?? null,
    };
  });
}
