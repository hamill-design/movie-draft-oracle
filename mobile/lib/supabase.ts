import "react-native-url-polyfill/auto";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient } from "@supabase/supabase-js";

// Same public project values the website ships with. They come from mobile/.env at build time;
// the fallback keeps the app from crashing at launch if a build ever misses the .env file.
const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || "https://zduruulowyopdstihfwk.supabase.co";
const supabaseAnonKey =
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpkdXJ1dWxvd3lvcGRzdGloZndrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTEzMTU1NTYsImV4cCI6MjA2Njg5MTU1Nn0.MzDpL-_nYR0jNEO-qcAf37tPz-b5DZpDCVrpy1F_saY";

// Same Supabase project as the web app. AsyncStorage persists the session on the
// device; detectSessionInUrl is web-only so we turn it off on native.
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
    // PKCE is the secure OAuth flow for native apps (Google sign-in).
    flowType: "pkce",
  },
});
