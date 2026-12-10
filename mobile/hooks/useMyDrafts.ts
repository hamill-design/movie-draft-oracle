import { useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { useAuth } from "../contexts/AuthContext";

// Your saved drafts for the Profile screen: the ones you created plus the ones you joined as a signed-in player.
// Mirrors the website's useDrafts hook (same tables, same merge rules), plus the readable name of special drafts.
export interface MyDraft {
  id: string;
  theme: string;
  option: string;
  /** Person / year / special-draft name, ready to show as the card title. */
  displayName: string;
  categories: string[];
  isComplete: boolean;
  isMultiplayer: boolean;
  createdAt: string;
  role: "host" | "guest";
  playerCount: number;
  leagueId: string | null;
  leagueName: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SELECT = "id, title, theme, option, participants, categories, is_complete, is_multiplayer, created_at, user_id";

// "Name|123" style options keep the person's name before the bar (web getCleanActorName).
const cleanName = (option: string) => (option.includes("|") ? option.split("|")[0] : option);

export function useMyDrafts() {
  const { user } = useAuth();
  const [drafts, setDrafts] = useState<MyDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(async () => {
    // Not signed in yet (still starting up): stay in "loading" so the screen doesn't flash "No drafts".
    if (!user) return;
    setError(null);
    try {
      const { data: owned, error: ownedError } = await supabase
        .from("drafts")
        .select(SELECT)
        .eq("user_id", user.id)
        .order("created_at", { ascending: false });
      if (ownedError) throw ownedError;

      const { data: joined, error: joinedError } = await supabase
        .from("draft_participants")
        .select(`draft_id, drafts!inner (${SELECT})`)
        .eq("user_id", user.id);
      if (joinedError) throw joinedError;

      // Prefer the host version when a draft shows up in both lists.
      const byId = new Map<string, any>();
      for (const row of (joined as any[]) ?? []) if (row?.drafts) byId.set(row.drafts.id, row.drafts);
      for (const d of (owned as any[]) ?? []) byId.set(d.id, d);
      const rows = Array.from(byId.values());

      // Multiplayer drafts count their players from draft_participants (drafts.participants can be empty).
      const counts = new Map<string, number>();
      const multiIds = rows.filter((d) => d.is_multiplayer).map((d) => d.id);
      if (multiIds.length > 0) {
        const { data: parts } = await supabase.from("draft_participants").select("draft_id").in("draft_id", multiIds);
        for (const p of (parts as any[]) ?? []) counts.set(p.draft_id, (counts.get(p.draft_id) ?? 0) + 1);
      }

      // Which league (if any) each draft belongs to.
      const leagueByDraft = new Map<string, { id: string; name: string }>();
      if (rows.length > 0) {
        const { data: links } = await supabase
          .from("league_drafts")
          .select("draft_id, league_id, added_at, leagues(name)")
          .in("draft_id", rows.map((d) => d.id))
          .not("draft_id", "is", null)
          .order("added_at", { ascending: false });
        for (const l of (links as any[]) ?? []) {
          if (!l.draft_id || leagueByDraft.has(l.draft_id)) continue;
          leagueByDraft.set(l.draft_id, { id: l.league_id, name: l.leagues?.name ?? "League" });
        }
      }

      // Special drafts store the spec draft's id as the option; look up the real names.
      const specIds = rows.filter((d) => d.theme === "spec-draft" && UUID.test(d.option ?? "")).map((d) => d.option as string);
      const specNames = new Map<string, string>();
      if (specIds.length > 0) {
        const { data: specs } = await (supabase as any).from("spec_drafts").select("id, name").in("id", specIds);
        for (const s of (specs as any[]) ?? []) specNames.set(s.id, s.name);
      }

      const mapped: MyDraft[] = rows.map((d) => {
        const participants = Array.isArray(d.participants) ? d.participants.length : 0;
        const link = leagueByDraft.get(d.id);
        const option: string = d.option ?? "";
        return {
          id: d.id,
          theme: d.theme ?? "",
          option,
          displayName:
            d.theme === "spec-draft" ? specNames.get(option) || (UUID.test(option) ? d.title || "Special draft" : option) : d.theme === "people" ? cleanName(option) : option || d.title || "Draft",
          categories: Array.isArray(d.categories) ? d.categories : [],
          isComplete: !!d.is_complete,
          isMultiplayer: !!d.is_multiplayer,
          createdAt: d.created_at ?? "",
          role: d.user_id === user.id ? "host" : "guest",
          playerCount: d.is_multiplayer ? (counts.get(d.id) ?? 0) : participants,
          leagueId: link?.id ?? null,
          leagueName: link?.name ?? null,
        };
      });
      mapped.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      setDrafts(mapped);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your drafts.");
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  // Same order the website uses: picks, then participants, then the draft itself.
  const deleteDraft = useCallback(
    async (draftId: string): Promise<boolean> => {
      await supabase.from("draft_picks").delete().eq("draft_id", draftId);
      await supabase.from("draft_participants").delete().eq("draft_id", draftId);
      const { error: e } = await supabase.from("drafts").delete().eq("id", draftId);
      if (e) return false;
      setDrafts((prev) => prev.filter((d) => d.id !== draftId));
      return true;
    },
    [],
  );

  return { drafts, loading, error, refetch, deleteDraft };
}
