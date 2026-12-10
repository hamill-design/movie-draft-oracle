import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { supabase } from "../lib/supabase";

// The pick clock, as decided by the server's "referee" (website: src/hooks/useDraftClock.ts). When a turn runs
// out (a bot's turn is 3 seconds) every open screen nudges the referee so the pick gets made; the database
// resolves each turn only once. Without a referee `enabled` stays false and the draft behaves as before.

interface ClockSnapshot {
  referee_enabled: boolean;
  pick_clock_seconds: number | null;
  deadline_at: string | null;
  server_now: string;
  participants: { participant_id: string; is_away: boolean }[];
}

const NUDGE_EVERY_MS = 8000;

export function useDraftClock({
  draftId,
  participantId,
  pickNumber,
  turnParticipantId,
  isComplete,
  passive = false,
}: {
  draftId: string | undefined;
  participantId: string | undefined;
  pickNumber: number | undefined;
  turnParticipantId: string | null | undefined;
  isComplete: boolean | undefined;
  /** Only watch the clock (the bottom nav): seeing it there doesn't count as being back in the draft. */
  passive?: boolean;
}) {
  const [snapshot, setSnapshot] = useState<ClockSnapshot | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const offset = useRef(0);
  const lastNudge = useRef(0);
  const away = useRef(false);

  const refresh = useCallback(async () => {
    if (!draftId || !participantId) return;
    const { data, error } = await supabase.rpc("get_draft_clock", { p_draft_id: draftId, p_participant_id: participantId });
    if (error || !data) return; // keep the last good clock through a blip
    const snap = data as unknown as ClockSnapshot;
    offset.current = Date.parse(snap.server_now) - Date.now();
    away.current = !!snap.participants?.some((p) => p.is_away && String(p.participant_id) === participantId);
    setSnapshot(snap);
  }, [draftId, participantId]);

  useEffect(() => {
    void refresh();
  }, [refresh, pickNumber, turnParticipantId, isComplete]);

  const enabled = snapshot?.referee_enabled === true;
  const deadline = enabled && snapshot?.deadline_at && !isComplete ? Date.parse(snapshot.deadline_at) : null;

  useEffect(() => {
    if (deadline == null) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [deadline]);

  const msLeft = deadline != null ? deadline - (nowMs + offset.current) : null;
  const secondsLeft = msLeft != null ? Math.max(0, Math.ceil(msLeft / 1000)) : null;
  const overdue = msLeft != null && msLeft <= 0;
  const nudgeWindow = Math.floor(nowMs / NUDGE_EVERY_MS);

  useEffect(() => {
    if (!overdue || !draftId || AppState.currentState !== "active") return;
    if (Date.now() - lastNudge.current < NUDGE_EVERY_MS - 500) return;
    lastNudge.current = Date.now();
    const timer = setTimeout(async () => {
      try {
        await supabase.functions.invoke("referee-tick", { body: { draftId } });
      } catch {
        // Offline: the server's scheduled sweep covers it.
      }
      void refresh();
    }, Math.floor(Math.random() * 1500));
    return () => clearTimeout(timer);
  }, [overdue, draftId, refresh, nudgeWindow]);

  // Coming back: a player marked Away gets a full turn again, but only when they actually do something —
  // open the draft, bring the app forward, or touch the screen. Otherwise someone who walked off stays Away.
  const returning = useRef(false);
  const comeBack = useCallback(async () => {
    if (passive || !away.current || returning.current || !draftId || !participantId) return;
    returning.current = true;
    await supabase.rpc("return_to_draft", { p_draft_id: draftId, p_participant_id: participantId });
    returning.current = false;
    await refresh();
  }, [passive, draftId, participantId, refresh]);

  // Opening the draft is itself coming back (once, on the first answer).
  const opened = useRef(false);
  const loaded = snapshot != null;
  useEffect(() => {
    if (!loaded || opened.current) return;
    opened.current = true;
    void comeBack();
  }, [loaded, comeBack]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh().then(comeBack);
    });
    return () => sub.remove();
  }, [comeBack, refresh]);

  return {
    enabled,
    pickClockSeconds: enabled ? (snapshot?.pick_clock_seconds ?? null) : null,
    secondsLeft,
    comeBack,
  };
}
