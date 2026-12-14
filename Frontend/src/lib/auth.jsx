import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { createClient } from "@supabase/supabase-js";

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || "").trim();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || "").trim();

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseAnonKey &&
    !supabaseUrl.includes("YOUR_PROJECT_REF") &&
    !supabaseAnonKey.includes("YOUR_SUPABASE"),
);

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

const GUEST_KEY = "repo_agent_guest_session_id";
let memoryGuestId = null;

function generateUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getGuestSessionId() {
  if (typeof window === "undefined") {
    if (!memoryGuestId) memoryGuestId = generateUuid();
    return memoryGuestId;
  }
  try {
    let existing = window.sessionStorage.getItem(GUEST_KEY);
    if (!existing) {
      existing = generateUuid();
      window.sessionStorage.setItem(GUEST_KEY, existing);
    }
    return existing;
  } catch {
    if (!memoryGuestId) memoryGuestId = generateUuid();
    return memoryGuestId;
  }
}

const AuthContext = createContext({
  user: null,
  session: null,
  loading: false,
  isAuthenticated: false,
  isSupabaseConfigured: false,
  guestSessionId: "",
  signInWithPassword: async () => ({ error: new Error("Auth not initialized") }),
  signUpWithPassword: async () => ({ error: new Error("Auth not initialized") }),
  signInWithGitHub: async () => ({ error: new Error("Auth not initialized") }),
  signOut: async () => {},
});

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [guestSessionId] = useState(() => getGuestSessionId());

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data?.session ?? null);
      setLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession ?? null);
      setLoading(false);
    });

    return () => {
      active = false;
      listener?.subscription?.unsubscribe();
    };
  }, []);

  const signInWithPassword = useCallback(async (email, password) => {
    if (!supabase) return { error: new Error("Supabase is not configured. Check Frontend/.env.") };
    return supabase.auth.signInWithPassword({ email, password });
  }, []);

  const signUpWithPassword = useCallback(async (email, password) => {
    if (!supabase) return { error: new Error("Supabase is not configured. Check Frontend/.env.") };
    return supabase.auth.signUp({ email, password });
  }, []);

  const signInWithGitHub = useCallback(async () => {
    if (!supabase) return { error: new Error("Supabase is not configured. Check Frontend/.env.") };
    const redirectTo = typeof window !== "undefined" ? `${window.location.origin}/` : undefined;
    return supabase.auth.signInWithOAuth({ provider: "github", options: { redirectTo } });
  }, []);

  const signOut = useCallback(async () => {
    if (!supabase) return;
    await supabase.auth.signOut();
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user: session?.user ?? null,
        session,
        loading,
        isAuthenticated: Boolean(session?.user),
        isSupabaseConfigured,
        guestSessionId,
        signInWithPassword,
        signUpWithPassword,
        signInWithGitHub,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
