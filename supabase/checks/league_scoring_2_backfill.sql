-- League scoring, Phase 1: BACKFILL. Run it AFTER the migration is pasted. Paste it, run it, read the answer, repeat.
--
-- It works through the finished drafts oldest first (a draft's par is built from the drafts before it) and answers with
-- a line like  {"failed": 0, "due_now": 310, "processed": 50, "not_yet_listed": 100}.
-- Keep running it until "due_now" and "not_yet_listed" are both 0. Then run league_scoring_3_after.sql.
--
-- You do not have to do this by hand: the 2-minute job does 10 drafts per run, so it would finish by itself in a couple of hours.
-- If a run is slow or times out, nothing is lost: change 50 to 20 and run it again.

select public.stamp_pending_draft_results(50);
