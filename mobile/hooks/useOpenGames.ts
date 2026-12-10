import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { fetchOpenGames, type OpenGameRow } from "../lib/publicPlay";

// The public drafts people can join right now. Refreshes itself every 20 seconds while the app is open.
// A slow database shows the empty state after a few seconds instead of leaving placeholders pulsing.
const PATIENCE_MS = 6000;

export function useOpenGames(limit = 12) {
  const [games, setGames] = useState<OpenGameRow[] | null>(null);
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    inFlight.current = true;
    const giveUp = setTimeout(() => setGames((prev) => prev ?? []), PATIENCE_MS);
    try {
      setGames(await fetchOpenGames(limit));
    } catch {
      setGames((prev) => prev ?? []);
    } finally {
      clearTimeout(giveUp);
      inFlight.current = false;
    }
  }, [limit]);

  useEffect(() => {
    load();
    const id = setInterval(() => {
      if (AppState.currentState === "active" && !inFlight.current) load();
    }, 20000);
    return () => clearInterval(id);
  }, [load]);

  return { games, reload: load };
}
