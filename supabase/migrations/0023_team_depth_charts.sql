-- Real, ESPN-sourced depth-chart order per team/position — feeds the
-- handcuff detection in lib/autopilot/waiverDecisions.ts. Only QB/RB/TE:
-- lib/espn/depthCharts.ts's own comment explains why WR is excluded (its
-- depth chart splits into three separate slot groups, not one clean
-- ordered list).
create table team_depth_charts (
  nfl_team text not null,
  position text not null check (position in ('QB', 'RB', 'TE')),
  depth_rank integer not null,
  espn_player_id integer not null,
  player_name text not null,
  fetched_at timestamptz not null default now(),
  primary key (nfl_team, position, depth_rank)
);
