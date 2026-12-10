import { supabase } from "./supabase";

// The app's side of the website's public play (src/lib/publicPlayApi.ts): the list of open drafts,
// joining one, and joining a private draft with its 8-character invite code.

export interface OpenGameRow {
  draft_id: string;
  title: string;
  theme: string;
  option: string;
  table_size: number;
  joined_count: number;
  seats_open: number;
  host_name: string | null;
  pick_clock_seconds: number;
  rated: boolean;
  created_at: string;
  i_joined: boolean;
  category_count?: number | null;
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message || "Something went wrong. Please try again.");
  return data as T;
}

export const fetchOpenGames = (limit = 12) => rpc<OpenGameRow[]>("list_open_games_preview", { p_limit: limit });

/** Joining a public draft needs a player name strangers can see; use the one from settings when there is one. */
async function ensurePublicName(): Promise<void> {
  try {
    const status = await rpc<{
      signed_in?: boolean;
      available?: boolean;
      banned?: boolean;
      has_public_name?: boolean;
    }>("public_play_status");
    if (status.signed_in && status.available && !status.banned && !status.has_public_name) {
      const claimed = await rpc<{ public_name: string | null; reason?: string | null }>("claim_public_name");
      if (!claimed.public_name) {
        throw new Error(claimed.reason ?? "Choose a public player name in your settings on moviedrafter.com first.");
      }
    }
  } catch (e) {
    // Only a real "no name" answer should stop the join; a hiccup in the lookup should not.
    if (e instanceof Error && /name/i.test(e.message)) throw e;
  }
}

export async function joinPublicTable(draftId: string): Promise<string> {
  await ensurePublicName();
  const res = await rpc<{ draft_id: string; already_joined: boolean }>("join_public_table", { p_draft_id: draftId });
  return res?.draft_id ?? draftId;
}

// Same rules as the website's validation (src/utils/inputValidation.ts).
export const INVITE_CODE_PATTERN = /^[A-Z0-9]{8}$/;
export const PARTICIPANT_NAME_PATTERN = /^[a-zA-Z0-9\s\-_.]+$/;

export function validateJoinForm(code: string, name: string): string | null {
  if (!INVITE_CODE_PATTERN.test(code.trim().toUpperCase())) return "Invite code must be 8 alphanumeric characters";
  const n = name.trim();
  if (n.length < 1 || n.length > 50 || !PARTICIPANT_NAME_PATTERN.test(n)) {
    return "Participant name must be 1-50 characters, alphanumeric with spaces, hyphens, dots, underscores only";
  }
  return null;
}

export async function joinDraftByCode(code: string, name: string, userId: string): Promise<string> {
  const rows = await rpc<any[]>("join_draft_by_invite_code_guest", {
    invite_code_param: code.trim().toUpperCase(),
    participant_name_param: name.trim(),
    p_guest_session_id: userId,
  });
  const id = rows?.[0]?.draft_id;
  if (!id) throw new Error("No draft found for that code.");
  return id as string;
}

/** "90 sec", "2 min", "4 hr" — the short form on the cards. */
export function describeClockShort(seconds: number): string {
  if (seconds < 3600) return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} sec`;
  return `${Math.round(seconds / 3600)} hr`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cleanActor = (s: string) => (s.includes("|") ? s.split("|")[0] : s);

/** What the card calls the draft: a person's name, "2002 films", or the draft's own title. */
export function gameCardTitle(game: OpenGameRow): string {
  const option = (game.option ?? "").toString().trim();
  if (game.theme === "people" && option) return cleanActor(option).trim();
  if (game.theme === "year" && /^\d{4}$/.test(option)) return `${option} films`;
  const title = (game.title ?? "").toString().trim();
  if (title && !UUID.test(title)) return title;
  return option && !UUID.test(option) ? option : "Movie draft";
}

// ── Opening your own public game (website: src/hooks/useOpenGameSetup.ts) ──────────

export interface PublicPlayStatus {
  /** Public play is open to this visitor. */
  available?: boolean;
  signed_in?: boolean;
  banned?: boolean;
  /** They have a player name strangers can see. */
  has_public_name?: boolean;
  /** Why the name in their settings couldn't be used. */
  name_reason?: string | null;
}

/** Public play status. A player with no public name yet gets the one from their settings, like on the website. */
export async function fetchPublicPlayStatus(): Promise<PublicPlayStatus> {
  const s = await rpc<PublicPlayStatus>("public_play_status");
  if (s.signed_in && s.available && !s.banned && !s.has_public_name) {
    try {
      const c = await rpc<{ public_name: string | null; reason?: string | null }>("claim_public_name");
      if (c.public_name) return { ...s, has_public_name: true };
      return { ...s, name_reason: c.reason ?? null };
    } catch {
      // A hiccup: leave them to type a name.
    }
  }
  return s;
}

export const setPublicName = (name: string) => rpc<{ public_name: string }>("set_public_name", { p_name: name });

/** The website's clock presets for public games (src/config/referee.ts). 2 minutes or less plays live. */
export const TABLE_CLOCK_OPTIONS = [
  { seconds: 30, label: "30 seconds", speed: "Live" },
  { seconds: 60, label: "1 minute", speed: "Live" },
  { seconds: 90, label: "90 seconds", speed: "Live" },
  { seconds: 120, label: "2 minutes", speed: "Live" },
  { seconds: 3600, label: "1 hour", speed: "Slow" },
  { seconds: 14400, label: "4 hours", speed: "Slow" },
  { seconds: 43200, label: "12 hours", speed: "Slow" },
  { seconds: 86400, label: "24 hours", speed: "Slow" },
];

/** Opens the game on the server and returns its id. Throws with a plain-English message if it can't. */
export async function createOpenGame(game: {
  title: string;
  theme: string;
  option: string;
  categories: string[];
  seats: number;
  pickClockSeconds: number;
  rated: boolean;
  startAt: Date | null;
}): Promise<string> {
  const { draft_id } = await rpc<{ draft_id: string }>("create_public_table", {
    p_title: (game.title.trim() || "Open game").slice(0, 200),
    p_theme: game.theme,
    p_option: game.option,
    p_categories: game.categories,
    p_table_size: game.seats,
    p_pick_clock_seconds: game.pickClockSeconds,
    p_rated: game.rated,
    p_scheduled_start_at: game.startAt ? game.startAt.toISOString() : null,
  });
  return draft_id;
}

// ── The waiting room and a running public game (website: src/lib/publicPlayApi.ts) ──

export interface TableParticipant {
  user_id: string | null;
  name: string;
  avatar_url: string | null;
  is_host: boolean;
  is_ai: boolean;
  ready: boolean;
  /** Their lobby checked in within the last 30 seconds. */
  online?: boolean;
  is_me: boolean;
  /** "invited" = a seat held for someone who hasn't taken it yet. */
  status?: "joined" | "invited";
  participant_id?: string | null;
  email?: string | null;
}

export interface TableInfo {
  theme: string;
  option: string;
  is_quick: boolean;
  draft_id: string;
  status: "forming" | "active" | "complete" | "cancelled";
  cancel_reason: string | null;
  categories: string[];
  table_size: number;
  pick_clock_seconds: number;
  speed: "live" | "slow";
  scheduled_start_at: string | null;
  rated: boolean;
  ready_check_expires_at: string | null;
  server_now: string;
  i_joined: boolean;
  i_am_host: boolean;
  participants: TableParticipant[];
}

export interface MyDraftState {
  status: string;
  i_joined: boolean;
  i_left: boolean;
}

export type ReportReason = "abusive_name" | "cheating" | "harassment" | "spam" | "other";

export const REPORT_REASONS: { value: ReportReason; label: string }[] = [
  { value: "abusive_name", label: "Offensive name" },
  { value: "harassment", label: "Harassment or abuse" },
  { value: "cheating", label: "Cheating" },
  { value: "spam", label: "Spam" },
  { value: "other", label: "Something else" },
];

export const CANCEL_REASON_TEXT: Record<string, string> = {
  host_cancelled: "The host cancelled this table.",
  host_no_show: "The host didn't start the draft in time.",
  host_left: "The host left and nobody could take over.",
  everyone_left: "Everyone left the table.",
};

export const tableApi = {
  info: (draftId: string) => rpc<TableInfo>("get_table_info", { p_draft_id: draftId }),
  /** The host's Start. Empty seats fill with bots. */
  start: (draftId: string) => rpc<unknown>("start_public_table", { p_draft_id: draftId, p_fill_bots: true }),
  setReady: (draftId: string, ready: boolean) => rpc<unknown>("set_my_ready", { p_draft_id: draftId, p_ready: ready }),
  confirmReady: (draftId: string) => rpc<unknown>("confirm_ready", { p_draft_id: draftId }),
  /** "I'm looking at this lobby": a seat whose player is away for a while is let go. */
  checkin: (draftId: string) => rpc<unknown>("lobby_checkin", { p_draft_id: draftId }),
  leave: (draftId: string) => rpc<unknown>("leave_public_table", { p_draft_id: draftId }),
  cancel: (draftId: string) => rpc<unknown>("cancel_public_table", { p_draft_id: draftId }),
  kick: (draftId: string, userId: string) => rpc<unknown>("kick_player", { p_draft_id: draftId, p_user: userId }),
  block: (userId: string) => rpc<unknown>("block_player", { p_user: userId }),
  report: (userId: string, draftId: string, reason: ReportReason) =>
    rpc<unknown>("report_player", { p_reported: userId, p_draft: draftId, p_reason: reason, p_details: null }),
  /** The host's Edit: only what's passed is changed. */
  setSettings: (draftId: string, s: { seats?: number; clock?: number; rated?: boolean; categories?: string[] }) =>
    rpc<unknown>("set_table_settings", {
      p_draft_id: draftId,
      p_table_size: s.seats ?? null,
      p_pick_clock_seconds: s.clock ?? null,
      p_rated: s.rated ?? null,
      p_categories: s.categories ?? null,
    }),
  setSchedule: (draftId: string, iso: string | null) => rpc<unknown>("set_table_schedule", { p_draft_id: draftId, p_scheduled_start_at: iso }),
  leaveStarted: (draftId: string) => rpc<unknown>("leave_started_draft", { p_draft_id: draftId }),
  myDraftState: (draftId: string) => rpc<MyDraftState | null>("get_my_draft_state", { p_draft_id: draftId }),
};

/** The website's Quick Play: join a game that's waiting, otherwise open a lobby of your own. Returns the draft id. */
export async function quickPlay(): Promise<string> {
  await ensurePublicName();
  const joined = await rpc<{ found: boolean; draft_id?: string }>("quick_join");
  if (joined.found && joined.draft_id) return joined.draft_id;
  return (await rpc<{ draft_id: string }>("quick_start")).draft_id;
}
