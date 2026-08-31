-- Global sleeper_player_id -> ESPN player id mapping. Previously derived
-- transiently, per-request, only for players a real connected league's
-- roster/free-agent read happened to return (see lib/players/nameMatch.ts)
-- -- there was no persisted "here's every player's ESPN id" anywhere.
-- Populated by lib/players/syncEspnIdentity.ts from ESPN's own global,
-- unauthenticated players endpoint (confirmed via a real captured
-- request: GET .../seasons/{year}/players?view=players_wl returns every
-- player ESPN tracks, no league context, no cookies needed).
alter table players add column espn_player_id integer;
alter table players add column espn_percent_owned numeric;
create index on players (espn_player_id) where espn_player_id is not null;
