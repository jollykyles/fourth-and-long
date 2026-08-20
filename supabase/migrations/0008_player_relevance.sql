-- Sleeper's own consensus fantasy-relevance signal (lower = more relevant;
-- obscure/camp players get a very high number or null) and active-roster
-- status, neither of which were being synced. Without them, draft ranking
-- had no way to distinguish a real rostered contributor from a UDFA/camp
-- body who put up gaudy garbage-time stats in a single preseason series.
alter table players add column search_rank integer;
alter table players add column active boolean;
