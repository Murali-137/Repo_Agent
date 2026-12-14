import { useState } from "react";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";

function LoginPage() {
  const navigate = useNavigate();
  const {
    isAuthenticated,
    user,
    isSupabaseConfigured,
    signInWithPassword,
    signUpWithPassword,
    signInWithGitHub,
    signOut,
  } = useAuth();
  const [mode, setMode] = useState("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setError("");
    setInfo("");
    setSubmitting(true);

    try {
      if (mode === "signin") {
        const { error: err } = await signInWithPassword(email.trim(), password);
        if (err) throw err;
        toast.success("Signed in");
        navigate({ to: "/" });
      } else {
        const { data, error: err } = await signUpWithPassword(email.trim(), password);
        if (err) throw err;
        if (data?.session) {
          toast.success("Account created");
          navigate({ to: "/" });
        } else {
          setInfo("Account created. Check your email for a confirmation link, or sign in once confirmed.");
          setMode("signin");
        }
      }
    } catch (err) {
      setError(err?.message || "Authentication failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-[#100f0e] px-4 py-12 text-[#f2efe9]">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(60%_45%_at_50%_0%,rgba(255,255,255,0.055),transparent_70%)]" />

      <div className="relative z-10 w-full max-w-sm overflow-hidden rounded-xl border border-[#2b2824] bg-[#141312] shadow-[inset_0_1px_0_rgba(255,255,255,0.11),0_30px_80px_rgba(0,0,0,0.72)]">
        <div className="flex items-center justify-between border-b border-[#262421] bg-[linear-gradient(180deg,rgba(255,255,255,0.075)_0%,rgba(255,255,255,0.015)_100%)] px-6 py-4">
          <div className="flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded-[4px] border border-[#3a3631] bg-[#1c1a18] font-mono text-[10px] font-semibold text-[#d97745] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
              R
            </span>
            <span className="text-[13px] font-medium text-[#f2efe9]">Repo Agent</span>
          </div>
          <Link to="/" className="inline-flex items-center gap-1 text-xs text-[#8c877f] hover:text-[#f2efe9]">
            <ArrowLeft className="h-3.5 w-3.5" />
            Home
          </Link>
        </div>

        <div className="p-6">
          <h1 className="text-lg font-semibold tracking-[-0.02em] text-[#f5f2ec]">
            {isAuthenticated ? "Account" : mode === "signin" ? "Sign in" : "Create account"}
          </h1>
          <p className="mt-1 text-xs text-[#8c877f]">
            {isAuthenticated
              ? `Signed in as ${user?.email}`
              : "Persist your ingested repositories across sessions."}
          </p>

          {!isSupabaseConfigured && (
            <div className="mt-4 rounded-[5px] border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
              Configure <code className="font-mono">VITE_SUPABASE_URL</code> and{" "}
              <code className="font-mono">VITE_SUPABASE_ANON_KEY</code> in <code className="font-mono">Frontend/.env</code>.
            </div>
          )}

          {isAuthenticated ? (
            <div className="mt-6 flex flex-col gap-2.5">
              <Button
                className="bg-[linear-gradient(180deg,#f5f2ec_0%,#e2ddd4_100%)] text-[#121110] shadow-[inset_0_1px_0_#ffffff] hover:brightness-105"
                onClick={() => navigate({ to: "/" })}
              >
                Go to Projects
              </Button>
              <Button
                variant="secondary"
                className="border border-[#2c2925] bg-[#1e1c1a] text-[#cfc9bf] hover:bg-[#262421]"
                onClick={async () => {
                  await signOut();
                  toast.success("Signed out");
                }}
              >
                Sign Out
              </Button>
            </div>
          ) : (
            <>
              <div className="mt-5 grid grid-cols-2 rounded-[5px] border border-[#262421] bg-[#100f0e] p-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setMode("signin");
                    setError("");
                  }}
                  className={`rounded-[4px] py-1.5 font-medium transition-colors ${
                    mode === "signin"
                      ? "bg-[#22201d] text-[#f2efe9] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      : "text-[#7a746c] hover:text-[#cfc9bf]"
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode("signup");
                    setError("");
                  }}
                  className={`rounded-[4px] py-1.5 font-medium transition-colors ${
                    mode === "signup"
                      ? "bg-[#22201d] text-[#f2efe9] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      : "text-[#7a746c] hover:text-[#cfc9bf]"
                  }`}
                >
                  Sign Up
                </button>
              </div>

              <form onSubmit={handleSubmit} className="mt-5 space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="auth-email" className="text-xs font-medium text-[#cfc9bf]">
                    Email
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="h-9 w-full rounded-[5px] border border-[#2d2a26] bg-[#100f0e] px-3 text-xs text-[#f2efe9] outline-none placeholder:text-[#5c5750] focus:border-[#d97745]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="auth-password" className="text-xs font-medium text-[#cfc9bf]">
                    Password
                  </label>
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="h-9 w-full rounded-[5px] border border-[#2d2a26] bg-[#100f0e] px-3 text-xs text-[#f2efe9] outline-none placeholder:text-[#5c5750] focus:border-[#d97745]"
                  />
                </div>

                {error && (
                  <div className="rounded-[5px] border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                    {error}
                  </div>
                )}

                {info && (
                  <div className="rounded-[5px] border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                    {info}
                  </div>
                )}

                <Button
                  type="submit"
                  className="w-full bg-[linear-gradient(180deg,#f5f2ec_0%,#e2ddd4_100%)] text-[#121110] shadow-[inset_0_1px_0_#ffffff] hover:brightness-105"
                  disabled={submitting || !isSupabaseConfigured}
                >
                  {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {mode === "signin" ? "Sign In" : "Create Account"}
                </Button>
              </form>

              <div className="my-4 flex items-center gap-3 font-mono text-[10px] uppercase tracking-wider text-[#6d6861]">
                <span className="h-px flex-1 bg-[#262421]" />
                <span>or</span>
                <span className="h-px flex-1 bg-[#262421]" />
              </div>

              <Button
                type="button"
                variant="secondary"
                className="w-full border border-[#2c2925] bg-[#1a1816] text-[#cfc9bf] hover:bg-[#22201d]"
                disabled={!isSupabaseConfigured}
                onClick={async () => {
                  setError("");
                  const { error: err } = await signInWithGitHub();
                  if (err) setError(err?.message || "GitHub sign-in failed");
                }}
              >
                Continue with GitHub
              </Button>
            </>
          )}

          <div className="mt-6 border-t border-[#262421] pt-4 text-center">
            <Link to="/" className="text-xs text-[#8c877f] hover:text-[#f2efe9]">
              Continue as guest →
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/login")({
  ssr: false,
  head: () => ({ meta: [{ title: "Sign In — Repo Agent" }] }),
  component: LoginPage,
});
