import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { tableApi, type TableInfo } from "../lib/publicPlay";
import { showAlert } from "../lib/alert";

// A public game's waiting room: keeps the table fresh, tells the server we're looking at it (or the seat is
// let go), and notices being removed, becoming the host, and the draft starting.
export function useTableLobby(draftId: string, onStarted: () => void) {
  const [info, setInfo] = useState<TableInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [removed, setRemoved] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const offset = useRef(0);
  const wasSeated = useRef(false);
  const wasHost = useRef<boolean | null>(null);
  const started = useRef(false);
  const finalized = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await tableApi.info(draftId);
      offset.current = Date.parse(next.server_now) - Date.now();
      setInfo(next);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load this table.");
    }
  }, [draftId]);

  const fast = !!info?.ready_check_expires_at || info?.speed === "live";
  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (AppState.currentState === "active") void load();
    }, fast ? 1500 : 4000);
    return () => clearInterval(id);
  }, [load, fast]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const seatedAndForming = !!info?.i_joined && info?.status === "forming";
  useEffect(() => {
    if (!seatedAndForming) return;
    const checkin = () => {
      if (AppState.currentState === "active") tableApi.checkin(draftId).catch(() => {});
    };
    checkin();
    const id = setInterval(checkin, 20_000);
    const sub = AppState.addEventListener("change", (s) => s === "active" && checkin());
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [seatedAndForming, draftId]);

  useEffect(() => {
    if (!info) return;
    if (info.i_joined) {
      wasSeated.current = true;
      setRemoved(false);
    } else if (wasSeated.current) setRemoved(true);
    if (wasHost.current === false && info.i_am_host) {
      showAlert("You're now the host", "The previous host was away. Start the draft when everyone is ready.");
    }
    wasHost.current = info.i_am_host;
    if (info.status === "active" && info.i_joined && !started.current) {
      started.current = true;
      onStarted();
    }
  }, [info, onStarted]);

  const serverNow = nowMs + offset.current;
  const checkEnds = info?.ready_check_expires_at ? Date.parse(info.ready_check_expires_at) : null;
  const checkSecondsLeft = checkEnds != null ? Math.max(0, Math.ceil((checkEnds - serverNow) / 1000)) : null;

  // When a ready check runs out, the host's screen finishes it straight away.
  useEffect(() => {
    if (!info?.i_am_host || info.status !== "forming" || checkEnds == null) return;
    if (checkEnds > serverNow || finalized.current === info.ready_check_expires_at) return;
    finalized.current = info.ready_check_expires_at;
    tableApi.start(draftId).then(load, load);
  }, [checkEnds, serverNow, info, draftId, load]);

  const run = useCallback(
    async (key: string, fn: () => Promise<unknown>, failTitle: string): Promise<boolean> => {
      setBusy(key);
      try {
        await fn();
        await load();
        return true;
      } catch (e) {
        showAlert(failTitle, e instanceof Error ? e.message : "Please try again.");
        await load();
        return false;
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  return { info, error, busy, run, load, removed, serverNow, checkSecondsLeft };
}
