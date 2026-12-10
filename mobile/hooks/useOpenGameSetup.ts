import { useEffect, useState } from "react";
import { fetchPublicPlayStatus } from "../lib/publicPlay";

export interface OpenGameSettings {
  seats: number;
  /** Seconds per pick: 120 or less plays live, longer plays slowly over hours. */
  clock: number;
  rated: boolean;
  /** "2026-11-20", or "" for "when I press Start". */
  startDay: string;
  /** "19:30"; only used together with startDay. */
  startTime: string;
}

// Same defaults as the website.
const DEFAULTS: OpenGameSettings = { seats: 4, clock: 60, rated: true, startDay: "", startTime: "19:00" };

/** The chosen start time in the phone's own time zone, or null for "when I press Start". */
export function startDate({ startDay, startTime }: OpenGameSettings): Date | null {
  if (!startDay) return null;
  const [y, m, d] = startDay.split("-").map(Number);
  const [hh, mm] = startTime.split(":").map(Number);
  return new Date(y, m - 1, d, hh, mm);
}

/**
 * State for the "Who can join?" choice on the setup screen (website: src/hooks/useOpenGameSetup.ts):
 * friends I invite, or open to the public. League drafts are for members, so they can't be opened.
 * The choice stays on offer while the database is still answering or can't be reached; only a real
 * "closed" answer hides it.
 */
export function useOpenGameSetup(userId: string | undefined, leagueDraft: boolean) {
  const [available, setAvailable] = useState(true);
  // null = not known yet
  const [hasName, setHasName] = useState<boolean | null>(null);
  const [nameReason, setNameReason] = useState<string | null>(null);
  const [wantsOpen, setWantsOpen] = useState(false);
  const [settings, setSettings] = useState<OpenGameSettings>(DEFAULTS);

  // Asked again when "public" is chosen, in case the first lookup failed.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    fetchPublicPlayStatus()
      .then((s) => {
        if (cancelled) return;
        setAvailable(s.available === true);
        setHasName(s.has_public_name === true);
        setNameReason(s.name_reason ?? null);
      })
      .catch((e) => {
        // "Could not find the function" = public play isn't installed on this database.
        if (!cancelled && e instanceof Error && /could not find the function/i.test(e.message)) setAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, wantsOpen]);

  const isOpen = wantsOpen && available && !leagueDraft;

  /** Why the game can't be opened yet, in plain English. */
  const problem = (): string | null => {
    if (hasName === false) return "Choose your player name first. It is what other players will see.";
    const at = startDate(settings);
    if (at && at.getTime() <= Date.now()) return "Pick a start time in the future, or choose When I press Start.";
    return null;
  };

  return {
    offered: available,
    isOpen,
    setWantsOpen,
    settings,
    setSettings,
    hasName,
    nameReason,
    onNameSaved: () => setHasName(true),
    problem,
  };
}

export type OpenGameSetup = ReturnType<typeof useOpenGameSetup>;
