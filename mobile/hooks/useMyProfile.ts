import { useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { useAuth } from "../contexts/AuthContext";

type ProfileRow = { name: string | null; avatar_url: string | null; email: string | null; marketing_emails_opt_in: boolean | null };

// Anyone showing the profile (footer picture, Profile screen) re-reads it when someone edits it.
const listeners = new Set<() => void>();
export const notifyProfileChanged = () => listeners.forEach((l) => l());

// The signed-in person's own profile row (reading your own row is always allowed).
export function useMyProfile() {
  const { user } = useAuth();
  const [profile, setProfile] = useState<ProfileRow | null>(null);

  const load = useCallback(async () => {
    if (!user) {
      setProfile(null);
      return;
    }
    const { data } = await supabase
      .from("profiles")
      .select("name, avatar_url, email, marketing_emails_opt_in")
      .eq("id", user.id)
      .maybeSingle();
    setProfile((data as ProfileRow | null) ?? { name: null, avatar_url: null, email: user.email ?? null, marketing_emails_opt_in: false });
  }, [user?.id]);

  useEffect(() => {
    load();
    listeners.add(load);
    return () => {
      listeners.delete(load);
    };
  }, [load]);

  return {
    name: profile?.name || user?.email || "",
    avatarUrl: profile?.avatar_url ?? null,
    email: profile?.email || user?.email || "",
    marketingOptIn: !!profile?.marketing_emails_opt_in,
    loaded: profile !== null,
    refresh: load,
  };
}
