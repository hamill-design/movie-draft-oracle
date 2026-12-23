export type DraftParticipantRow = { draft_id: string; user_id: string | null; participant_name: string; status?: 'invited' | 'joined' | 'left' };
export type DraftPickRow = { draft_id: string; player_name: string; calculated_score: number | null };

export type LeagueDraftMetricPack = {
  participantCount: number;
  byParticipantName: Record<string, number>;
  contributionByUserId: Record<string, number>;
};

/** Aggregate picks + participants into per-draft metrics: how many played, and a placement for drafts without a par. */
export function buildLeagueDraftMetrics(
  draftId: string,
  picks: DraftPickRow[],
  participants: DraftParticipantRow[],
): LeagueDraftMetricPack {
  const parts = participants.filter(p => p.draft_id === draftId);
  const byParticipantName: Record<string, number> = {};
  for (const p of parts) {
    byParticipantName[p.participant_name] = 0;
  }
  for (const pick of picks) {
    if (pick.draft_id !== draftId) continue;
    const add = Number(pick.calculated_score) || 0;
    byParticipantName[pick.player_name] = (byParticipantName[pick.player_name] ?? 0) + add;
  }

  const contributionByUserId: Record<string, number> = {};
  for (const p of parts) {
    if (p.user_id) {
      contributionByUserId[p.user_id] = byParticipantName[p.participant_name] ?? 0;
    }
  }

  return {
    participantCount: parts.length,
    byParticipantName,
    contributionByUserId,
  };
}

/** 1-based placement among all participants (including guests) by total pick score. */
export function draftPlacementRank(
  userId: string | undefined,
  participants: DraftParticipantRow[],
  draftId: string,
  byParticipantName: Record<string, number>,
): number | null {
  if (!userId) return null;
  const myName = participants.find(
    p => p.draft_id === draftId && p.user_id === userId,
  )?.participant_name;
  if (!myName) return null;

  const sorted = Object.entries(byParticipantName).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const idx = sorted.findIndex(([name]) => name === myName);
  return idx >= 0 ? idx + 1 : null;
}

export function placementOrdinalLabel(rank: number): string {
  if (rank === 1) return 'First Place';
  if (rank === 2) return 'Second Place';
  if (rank === 3) return 'Third Place';
  const v = rank % 100;
  const suffix = (() => {
    if (v >= 11 && v <= 13) return 'th';
    switch (rank % 10) {
      case 1: return 'st';
      case 2: return 'nd';
      case 3: return 'rd';
      default: return 'th';
    }
  })();
  return `${rank}${suffix} Place`;
}
