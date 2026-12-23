// League scoring on screen. The numbers themselves are worked out in the database (docs/league-scoring-plan.md); this is
// only how they are read and shown. The phone app has the same file at mobile/lib/leagueScore.ts: change both together.

/** Where a finished league draft stands. */
export type DraftState = 'counted' | 'queued' | 'waiting_scores' | 'waiting_votes' | 'no_history' | 'empty';

/** One league draft, for one member who played it (view league_draft_results). */
export interface LeagueDraftResult {
  league_id: string;
  draft_id: string;
  user_id: string;
  draft_date: string;
  counted: boolean;
  state: DraftState;
  movies_counted: number | null;
  final_score: number | null;
  draft_par: number | null;
  draft_number: number | null;
  finish: number | null;
  players_at_table: number | null;
}

/** A league number as it is shown: +5.7, −3.0, 0.0, with a true minus sign so it lines up with the plus. */
export function formatLeagueNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const digits = Math.abs(rounded).toFixed(1);
  if (rounded > 0) return `+${digits}`;
  if (rounded < 0) return `−${digits}`;
  return digits;
}

/**
 * The rank beside each standings row, in the order the database returns them (20+ movies first, then by number).
 * Equal numbers share a rank (1, 1, 3). Someone with no scored draft yet has no rank.
 */
export function standingRanks(
  rows: { league_number: number | null; provisional: boolean }[],
): (number | null)[] {
  const ranks: (number | null)[] = [];
  rows.forEach((row, i) => {
    if (row.league_number == null) {
      ranks.push(null);
      return;
    }
    const previous = rows[i - 1];
    const tied =
      i > 0 &&
      previous.league_number != null &&
      previous.provisional === row.provisional &&
      formatLeagueNumber(previous.league_number) === formatLeagueNumber(row.league_number);
    ranks.push(tied ? ranks[i - 1] : i + 1);
  });
  return ranks;
}

/**
 * Each member's standing after each draft, for the chart: the average of their draft numbers so far, a bigger draft
 * counting for more (the same maths as the standings). A member has no entry until their first scored draft.
 */
export function runningLeagueNumbers(
  orderedDraftIds: string[],
  results: LeagueDraftResult[],
): { draftId: string; draftNumber: Record<string, number>; running: Record<string, number> }[] {
  const byDraft = new Map<string, LeagueDraftResult[]>();
  for (const r of results) {
    if (!r.counted || r.draft_number == null) continue;
    const list = byDraft.get(r.draft_id);
    if (list) list.push(r);
    else byDraft.set(r.draft_id, [r]);
  }

  const totals = new Map<string, { sum: number; movies: number }>();
  const rows: { draftId: string; draftNumber: Record<string, number>; running: Record<string, number> }[] = [];

  for (const draftId of orderedDraftIds) {
    const list = byDraft.get(draftId);
    if (!list) continue;
    const draftNumber: Record<string, number> = {};
    for (const r of list) {
      const total = totals.get(r.user_id) ?? { sum: 0, movies: 0 };
      total.sum += Number(r.draft_number) * Number(r.movies_counted ?? 0);
      total.movies += Number(r.movies_counted ?? 0);
      totals.set(r.user_id, total);
      draftNumber[r.user_id] = Number(r.draft_number);
    }
    const running: Record<string, number> = {};
    totals.forEach((total, userId) => {
      if (total.movies > 0) running[userId] = Math.round((total.sum / total.movies) * 100) / 100;
    });
    rows.push({ draftId, draftNumber, running });
  }

  return rows;
}

/** The small label on a finished draft that has no number yet. Null when there is nothing to wait for. */
export function waitingLabel(state: DraftState | undefined): 'Scoring' | 'Voting open' | null {
  if (state === 'queued' || state === 'waiting_scores') return 'Scoring';
  if (state === 'waiting_votes') return 'Voting open';
  return null;
}
