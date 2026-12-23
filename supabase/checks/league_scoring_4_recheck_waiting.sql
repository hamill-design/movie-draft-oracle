-- League scoring: LOOK AGAIN at every draft that is waiting on scores, right now. Run it after pasting a fixed migration.
-- (They are otherwise looked at again on their own timetable: every few minutes for a fresh draft, once a day for an old one.)
-- It answers with the same kind of line as the backfill. Run league_scoring_3_after.sql afterwards to see where things stand.

update public.draft_stamp_status set next_check_at = now() where state = 'waiting_scores';

select public.stamp_pending_draft_results(150);
