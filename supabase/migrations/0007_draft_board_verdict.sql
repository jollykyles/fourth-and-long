-- record_draft_blurb's verdict (target/sleeper/watch) was being generated
-- by Claude but never actually persisted — the generation route's upsert
-- never included it. Real gap, not caught until inspecting real output.
alter table draft_board_entries add column verdict text;
