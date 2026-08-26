-- Real per-team display info (ESPN's own team name + logo, confirmed via a
-- real mTeam capture: teams[].name / teams[].logo) for the header team
-- switcher — distinct from league_name, which is the LEAGUE's name, not
-- this user's specific team within it. Synced the same way league settings
-- already are (lib/espn/syncLeagueSettings.ts), reusing the existing
-- settings_synced_at cadence rather than a new fetch.
alter table leagues add column team_name text;
alter table leagues add column team_logo_url text;
