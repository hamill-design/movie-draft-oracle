import { supabase } from "./supabase";
import { getGenreName } from "./specDraftGenreMapper";
import { getEligibleCategories, mergeOscarStatusFromSources } from "./movieCategoryUtils";
import type { DraftParticipant, DraftPickRow, DraftRoom } from "../hooks/useDraftRoom";
import type { PickerMovie } from "../hooks/useMovieSearch";

// Local ("pass the phone") drafts: everyone shares one device, nothing is multiplayer.
// Same rules as the website's local draft: players are shuffled, picks snake back and forth,
// everyone fills one slot per category, and AI players pick on their own.

export interface LocalPlayer {
  id: string;
  name: string;
  isAI: boolean;
}

export interface LocalDraftConfig {
  theme: string; // 'year' | 'people' | 'spec-draft' | ...
  option: string;
  optionLabel: string;
  categories: string[];
  players: LocalPlayer[]; // in the order they were added; player_id = index + 1
}

export const AI_NAMES = [
  "R2-D2",
  "C-3PO",
  "HAL 9000",
  "TARS",
  "Mechagodzilla",
  "R.O.B.",
  "The Think Tank",
  "Chappie",
  "Ultron",
  "J.A.R.V.I.S.",
  "Gort",
  "WALL-E",
  "Mikki",
  "Gigolo Joe",
  "B.R.A.I.N.",
  "T-1000",
  "T-800",
  "The Iron Giant",
];

export function shuffle<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** AI names that aren't already used, in random order. */
export function pickAINames(count: number, taken: string[]): string[] {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  return shuffle(AI_NAMES).filter((n) => !used.has(n.toLowerCase())).slice(0, count);
}

/** Snake order: round 1 goes first -> last, round 2 last -> first, and so on. Returns one player id per pick. */
export function snakeSequence(order: string[], rounds: number): string[] {
  const seq: string[] = [];
  for (let r = 0; r < rounds; r++) {
    const round = r % 2 === 0 ? order : [...order].reverse();
    seq.push(...round);
  }
  return seq;
}

/** Everything the existing board components need, built from the local draft's state. */
export function toRoom(
  config: LocalDraftConfig,
  draftId: string | null,
  order: string[],
  picks: DraftPickRow[],
  complete: boolean,
  sequence: string[],
): { draft: DraftRoom; participants: DraftParticipant[] } {
  const participants: DraftParticipant[] = config.players.map((p) => ({
    id: p.id,
    participant_id: p.id,
    user_id: null,
    guest_participant_id: null,
    participant_name: p.name,
    is_ai: p.isAI,
    status: "joined",
    is_host: false,
    joined_at: null,
  }));
  const currentId = complete ? null : (sequence[picks.length] ?? null);
  const draft: DraftRoom = {
    id: draftId ?? "local",
    title: config.optionLabel,
    theme: config.theme,
    option: config.option,
    categories: config.categories,
    current_turn_user_id: null,
    current_turn_participant_id: currentId,
    current_pick_number: picks.length + 1,
    is_complete: complete,
    is_multiplayer: false,
    invite_code: null,
    turn_order: order.map((id, i) => ({ round: 1, pick_number: i + 1, participant_id: id })),
  };
  return { draft, participants };
}

// ---- Saving (same rows the website writes for a local draft) ----

export async function createLocalDraftRow(userId: string, config: LocalDraftConfig): Promise<string> {
  const { data, error } = await supabase
    .from("drafts")
    .insert({
      title: config.optionLabel || config.option,
      theme: config.theme,
      option: config.option,
      participants: config.players.map((p) => JSON.stringify({ name: p.name, isAI: p.isAI })),
      categories: config.categories,
      is_complete: false,
      user_id: userId,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

const pickRecord = (draftId: string, pick: DraftPickRow) => ({
  draft_id: draftId,
  player_id: pick.player_id,
  player_name: pick.player_name,
  movie_id: pick.movie_id,
  movie_title: pick.movie_title,
  movie_year: pick.movie_year ?? null,
  movie_genre: (pick as any).movie_genre || "Unknown",
  category: pick.category,
  pick_order: pick.pick_order,
  poster_path: pick.poster_path ?? null,
  scoring_data_complete: false,
});

export async function appendLocalPick(draftId: string, pick: DraftPickRow) {
  const { error } = await supabase.from("draft_picks").insert(pickRecord(draftId, pick));
  if (error) throw error;
}

/** Safety net used when a draft finishes: make the saved picks exactly match what's on screen. */
export async function syncAllLocalPicks(draftId: string, picks: DraftPickRow[]) {
  const { error: delError } = await supabase.from("draft_picks").delete().eq("draft_id", draftId);
  if (delError) throw delError;
  if (picks.length > 0) {
    const { error } = await supabase.from("draft_picks").insert(picks.map((p) => pickRecord(draftId, p)));
    if (error) throw error;
  }
}

export async function markLocalDraftComplete(draftId: string) {
  const { error } = await supabase
    .from("drafts")
    .update({ is_complete: true, updated_at: new Date().toISOString() })
    .eq("id", draftId);
  if (error) throw error;
}

// ---- AI players ----

export interface AIMovie extends PickerMovie {
  voteAverage?: number;
  vote_count?: number;
  budget?: number;
  revenue?: number;
}

const cleanActor = (s: string) => (s.includes("|") ? s.split("|")[0] : s);

/** One pool of movies the AI chooses from for the whole draft (fetched once, then filtered per pick). */
export async function loadAIPool(theme: string, option: string): Promise<AIMovie[]> {
  let movies: AIMovie[] = [];
  if (theme === "spec-draft" && option) {
    const { data, error } = await supabase
      .from("spec_draft_movies")
      .select("movie_tmdb_id, movie_title, movie_year, movie_poster_path, movie_genres, is_sequel")
      .eq("spec_draft_id", option)
      .order("movie_title", { ascending: true });
    if (error) throw error;
    movies = (data ?? []).map((m: any) => ({
      id: m.movie_tmdb_id,
      tmdbId: m.movie_tmdb_id,
      title: m.movie_title,
      year: m.movie_year,
      poster_path: m.movie_poster_path,
      genre: Array.isArray(m.movie_genres)
        ? m.movie_genres.map((g: number) => getGenreName(g)).filter(Boolean).join(" ")
        : "",
      isSequel: m.is_sequel === true,
    }));
  } else {
    const category = theme === "people" ? "person" : theme === "year" ? "year" : "all";
    const body =
      category === "year"
        ? { category, searchQuery: option, movieSearchQuery: "", fetchAll: false, page: 1, pageLimit: 50 }
        : category === "person"
          ? { category, searchQuery: cleanActor(option), movieSearchQuery: "", fetchAll: false, page: 1, pageLimit: 50 }
          : { category: "all", searchQuery: "", fetchAll: true };
    const { data, error } = await supabase.functions.invoke("fetch-movies", { body });
    if (error) throw error;
    movies = (data?.results ?? data?.movies ?? []) as AIMovie[];
  }

  // Fold in cached Oscar status so the Academy Award category works for the AI too.
  const ids = movies.filter((m) => m.id && m.oscar_status == null).map((m) => m.id);
  if (ids.length > 0) {
    const cache = new Map<number, string>();
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await supabase
        .from("oscar_cache")
        .select("tmdb_id, oscar_status")
        .in("tmdb_id", ids.slice(i, i + 200));
      (data ?? []).forEach((r: any) => cache.set(r.tmdb_id, r.oscar_status));
    }
    movies = movies.map((m) => {
      const cached = cache.get(m.id);
      if (cached === undefined && m.oscar_status === undefined) return m;
      const merged = mergeOscarStatusFromSources(m.oscar_status, cached);
      return { ...m, oscar_status: merged.oscar_status, hasOscar: merged.hasOscar };
    });
  }
  return movies;
}

const GENRE_CATEGORIES = ["Action/Adventure", "Animated", "Comedy", "Drama/Romance", "Sci-Fi/Fantasy", "Horror/Thriller"];

function qualityScore(movie: AIMovie): number {
  let score = 0;
  const voteAverage = movie.voteAverage || 0;
  const voteCount = movie.vote_count || 0;
  if (voteAverage > 0 && voteCount >= 100) {
    score += voteAverage * 10;
    if (voteCount >= 1000) score += 5;
    if (voteCount >= 5000) score += 5;
  } else if (voteAverage > 0) {
    score += voteAverage * 5;
  }
  const oscar = movie.oscar_status || (movie.hasOscar ? "nominee" : null);
  if (oscar === "winner") score += 20;
  else if (oscar === "nominee") score += 10;
  if (movie.isBlockbuster) score += 5;
  if ((movie.budget || 0) >= 50_000_000) score += 3;
  if ((movie.revenue || 0) >= 100_000_000) score += 2;
  const year = movie.year || 0;
  if (year >= 1990 && year <= 2010) score += 2;
  return score;
}

/** Same selection the website's AI uses: best-rated eligible movie, with a little variety among near-ties. */
export function chooseAIMovie(args: {
  pool: AIMovie[];
  theme: string;
  option: string;
  category: string;
  allCategories: string[];
  takenIds: Set<number>;
  specCategories: Map<string, number[]>;
}): AIMovie | null {
  const { pool, theme, option, category, allCategories, takenIds, specCategories } = args;
  let unpicked = pool.filter((m) => m && m.title && !takenIds.has(m.id));
  // Year drafts: enforce the exact year (re-release metadata can leak other years in).
  if (theme === "year" && option) unpicked = unpicked.filter((m) => m.year === parseInt(option, 10));

  let available = unpicked.filter((m) => {
    if ((!m.genre || m.genre === "Unknown" || !m.genre.trim()) && GENRE_CATEGORIES.includes(category)) return false;
    return getEligibleCategories(m as any, allCategories, theme, option, specCategories).includes(category);
  });
  // Nothing fits (e.g. Blockbuster with only small films left): take the best of what remains so the draft can finish.
  if (available.length === 0) available = unpicked;
  if (available.length === 0) return null;

  const sorted = [...available].sort((a, b) => {
    const diff = qualityScore(b) - qualityScore(a);
    if (diff !== 0) return diff;
    const v = (b.voteAverage || 0) - (a.voteAverage || 0);
    if (v !== 0) return v;
    if (a.year && b.year) {
      const inA = a.year >= 1990 && a.year <= 2020;
      const inB = b.year >= 1990 && b.year <= 2020;
      if (inA && !inB) return -1;
      if (!inA && inB) return 1;
      return a.year - b.year;
    }
    return 0;
  });
  const top = sorted.slice(0, Math.min(3, sorted.length));
  const topScore = qualityScore(top[0]);
  const close = top.filter((m) => Math.abs(qualityScore(m) - topScore) <= 5);
  return close[close.length > 1 ? Math.floor(Math.random() * close.length) : 0] ?? sorted[0] ?? null;
}
