import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import { supabase } from "../lib/supabase";
import { useAuth } from "../contexts/AuthContext";

// The game the bottom nav points back to: one you're in that isn't over. Your turn comes first, then a
// draft that's running, then a lobby you're waiting in.
export interface ActiveGame {
  id: string;
  theme: string;
  option: string;
  title: string;
  started: boolean;
  myTurn: boolean;
  pickNumber: number;
  turnId: string | null;
}

// Old unfinished drafts shouldn't sit in the nav forever.
const LOBBY_FRESH_MS = 24 * 60 * 60 * 1000;
const DRAFT_FRESH_MS = 14 * 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const specNames = new Map<string, string>();

async function titleFor(d: any): Promise<string> {
  const option: string = d.option ?? "";
  if (d.theme === "people") return option.split("|")[0];
  if (d.theme === "year") return `${option} Movies`;
  if (d.theme === "spec-draft" && UUID.test(option)) {
    if (!specNames.has(option)) {
      const { data } = await (supabase as any).from("spec_drafts").select("name").eq("id", option).maybeSingle();
      if (data?.name) specNames.set(option, data.name);
    }
    return specNames.get(option) ?? d.title ?? "Special draft";
  }
  return d.title || option;
}

/** `routeKey` changes on every screen change, so the nav is re-checked as you move around. */
export function useActiveGame(routeKey: string) {
  const { user } = useAuth();
  const userId = user?.id;
  const [game, setGame] = useState<ActiveGame | null>(null);

  const load = useCallback(async () => {
    if (!userId) return setGame(null);
    const { data, error } = await (supabase as any)
      .from("draft_participants")
      .select(
        "status, left_at, drafts!inner(id, title, theme, option, is_complete, is_multiplayer, turn_order, current_pick_number, current_turn_participant_id, current_turn_user_id, created_at, updated_at, cancelled_at)",
      )
      .eq("user_id", userId)
      .eq("drafts.is_complete", false)
      .eq("drafts.is_multiplayer", true);
    if (error) return; // keep showing what we had through a blip

    const now = Date.now();
    const rows = (data ?? [])
      .filter((r: any) => r.status === "joined" && !r.left_at && !r.drafts.cancelled_at)
      .map((r: any) => {
        const d = r.drafts;
        const started = Array.isArray(d.turn_order) && d.turn_order.length > 0;
        const turnId: string | null = d.current_turn_participant_id || d.current_turn_user_id || null;
        const touched = Date.parse(d.updated_at ?? d.created_at);
        return { d, started, turnId, myTurn: started && turnId === userId, touched };
      })
      .filter((r: any) => now - r.touched < (r.started ? DRAFT_FRESH_MS : LOBBY_FRESH_MS))
      .sort((a: any, b: any) => Number(b.myTurn) - Number(a.myTurn) || Number(b.started) - Number(a.started) || b.touched - a.touched);

    const top = rows[0];
    if (!top) return setGame(null);
    setGame({
      id: top.d.id,
      theme: top.d.theme,
      option: top.d.option,
      title: await titleFor(top.d),
      started: top.started,
      myTurn: top.myTurn,
      pickNumber: top.d.current_pick_number ?? 0,
      turnId: top.turnId,
    });
  }, [userId]);

  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (AppState.currentState === "active") void load();
    }, 6000);
    const sub = AppState.addEventListener("change", (s) => s === "active" && void load());
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [load, routeKey]);

  return game;
}
