import { useCallback, useEffect, useState } from "react";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Circle,
  Loader2,
  LogOut,
  Menu,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  INGEST_STEPS,
  createProject,
  deleteProject,
  deriveRepoName,
  isValidRepoUrl,
  listProjects,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";

function formatRelativeTime(iso) {
  if (!iso) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
}

function repoSlug(url) {
  if (!url) return "";
  return url.replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "");
}

function StepIcon({ status }) {
  if (status === "running") return <Loader2 className="h-3.5 w-3.5 animate-spin text-[#d97745]" />;
  if (status === "done") return <Check className="h-3.5 w-3.5 text-emerald-400" />;
  if (status === "failed") return <X className="h-3.5 w-3.5 text-red-400" />;
  return <Circle className="h-3.5 w-3.5 text-[#524e48]" />;
}

function HomePage() {
  const navigate = useNavigate();
  const { user, isAuthenticated, loading: authLoading, signOut } = useAuth();
  const [projects, setProjects] = useState([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [deletingId, setDeletingId] = useState(null);

  const [repoUrl, setRepoUrl] = useState("");
  const [projectName, setProjectName] = useState("");
  const [creating, setCreating] = useState(false);
  const [steps, setSteps] = useState({});
  const [createError, setCreateError] = useState("");

  const loadHistory = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const items = await listProjects();
      setProjects(Array.isArray(items) ? items : []);
    } catch (err) {
      toast.error(err?.message || "Failed to load project history");
      setProjects([]);
    } finally {
      setLoadingProjects(false);
    }
  }, []);

  useEffect(() => {
    if (!authLoading) loadHistory();
  }, [authLoading, isAuthenticated, user?.id, loadHistory]);

  useEffect(() => {
    if (!modalOpen && !creating) {
      setRepoUrl("");
      setProjectName("");
      setSteps({});
      setCreateError("");
    }
  }, [modalOpen, creating]);

  const handleDelete = async (e, project) => {
    e.stopPropagation();
    if (deletingId) return;
    setDeletingId(project.id);
    try {
      await deleteProject(project.id);
      setProjects((prev) => prev.filter((p) => p.id !== project.id));
      toast.success(`Deleted "${project.name}"`);
    } catch (err) {
      toast.error(err?.message || "Failed to delete project");
    } finally {
      setDeletingId(null);
    }
  };

  const handleOpenProject = (project) => {
    if (project.status === "failed") {
      toast.error("Project ingestion failed", {
        description: project.error_message || "Delete this project and try creating it again.",
      });
      return;
    }
    navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
  };

  const suggestedName = isValidRepoUrl(repoUrl) ? deriveRepoName(repoUrl) : "";

  const handleCreate = async (e) => {
    e.preventDefault();
    if (creating) return;
    if (!isValidRepoUrl(repoUrl)) {
      setCreateError("Enter a valid public GitHub URL, e.g. https://github.com/owner/repo");
      return;
    }

    setCreateError("");
    setCreating(true);
    setSteps({});

    try {
      const project = await createProject(
        { repo_url: repoUrl.trim(), name: projectName.trim() || suggestedName },
        (evt) => setSteps((prev) => ({ ...prev, [evt.step]: evt.status })),
      );
      setProjects((prev) => [project, ...prev.filter((p) => p.id !== project.id)]);
      toast.success(`Project "${project.name}" is ready`);
      setModalOpen(false);
      navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
    } catch (err) {
      const msg = err?.message || "Failed to create project";
      setCreateError(msg);
      toast.error(msg);
    } finally {
      setCreating(false);
    }
  };

  const sidebarContent = (
    <aside className="relative flex h-full w-64 shrink-0 flex-col border-r border-[#262421] bg-[#141312]">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-[linear-gradient(180deg,rgba(255,255,255,0.045)_0%,transparent_100%)]" />

      <div className="relative flex h-12 items-center justify-between border-b border-[#262421] px-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-5 w-5 items-center justify-center rounded-[4px] border border-[#3a3631] bg-[#1c1a18] font-mono text-[10px] font-semibold text-[#d97745] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
            R
          </span>
          <span className="text-[13px] font-medium tracking-[-0.01em] text-[#f2efe9]">Repo Agent</span>
        </div>
        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          className="flex h-6 w-6 items-center justify-center rounded text-[#8c877f] hover:bg-[#1e1c1a] hover:text-[#f2efe9] md:hidden"
          aria-label="Close sidebar"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="relative flex items-center justify-between px-4 pb-2 pt-4">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-[#7a746c]">
          HISTORY
        </span>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="flex h-5 w-5 items-center justify-center rounded text-[#8c877f] transition-colors hover:bg-[#22201d] hover:text-[#f2efe9]"
          title="New project"
          aria-label="New project"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="relative flex-1 overflow-y-auto px-2 pb-3">
        {loadingProjects ? (
          <div className="space-y-1.5 px-2 pt-1">
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-10 w-full rounded bg-[#1d1b19]" />
            ))}
          </div>
        ) : projects.length === 0 ? (
          <div className="px-2.5 py-6 text-xs leading-relaxed text-[#7a746c]">
            {isAuthenticated
              ? "No saved projects yet."
              : "Projects created in this tab appear here for your session."}
          </div>
        ) : (
          <ul className="space-y-1">
            {projects.map((p, idx) => (
              <li key={p.id}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => handleOpenProject(p)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") handleOpenProject(p);
                  }}
                  className={`group flex cursor-pointer items-center justify-between gap-2 rounded-[5px] px-2.5 py-2 transition-all ${
                    idx === 0
                      ? "bg-[linear-gradient(180deg,rgba(255,255,255,0.075)_0%,rgba(255,255,255,0.03)_100%)] text-[#f2efe9] shadow-[inset_0_1px_0_rgba(255,255,255,0.09)]"
                      : "text-[#a8a299] hover:bg-[#1a1917] hover:text-[#f2efe9]"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {p.status === "ingesting" && (
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#d97745]" />
                      )}
                      {p.status === "failed" && (
                        <AlertCircle className="h-3 w-3 shrink-0 text-red-400" title="Ingest failed" />
                      )}
                      <span className="truncate text-[13px] font-medium">{p.name}</span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-[#6d6861]">
                      {repoSlug(p.repo_url)}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <span className="font-mono text-[10px] text-[#635e57] group-hover:hidden">
                      {formatRelativeTime(p.last_opened_at || p.created_at)}
                    </span>
                    <button
                      type="button"
                      disabled={deletingId === p.id}
                      onClick={(e) => handleDelete(e, p)}
                      className="hidden h-5 w-5 items-center justify-center rounded text-[#7a746c] hover:bg-[#2a2723] hover:text-red-400 group-hover:flex"
                      title="Delete project"
                      aria-label={`Delete ${p.name}`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="relative border-t border-[#262421] p-3">
        {isAuthenticated ? (
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-[#e7e3dc]">{user?.email}</div>
              <div className="font-mono text-[10px] text-[#6d6861]">Synced to Supabase</div>
            </div>
            <button
              type="button"
              onClick={async () => {
                await signOut();
                toast.success("Signed out");
              }}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#8c877f] transition-colors hover:bg-[#22201d] hover:text-[#f2efe9]"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <Link
            to="/login"
            className="flex items-center justify-between rounded-[5px] border border-[#2a2723] bg-[linear-gradient(180deg,rgba(255,255,255,0.045)_0%,rgba(255,255,255,0.015)_100%)] px-2.5 py-2 text-xs text-[#cfc9bf] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-colors hover:border-[#3d3832] hover:text-[#f2efe9]"
          >
            <span>Sign in to save history</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-[#d97745]" />
          </Link>
        )}
      </div>
    </aside>
  );

  return (
    <div className="relative flex h-screen overflow-hidden bg-[#100f0e] text-[#f2efe9]">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(65%_45%_at_58%_0%,rgba(255,255,255,0.055),transparent_70%)]" />

      <div className="relative z-10 hidden md:flex">{sidebarContent}</div>

      {sidebarOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div className="fixed inset-0 bg-black/75 backdrop-blur-xs" onClick={() => setSidebarOpen(false)} />
          <div className="relative z-50 flex h-full">{sidebarContent}</div>
        </div>
      )}

      <main className="relative z-10 flex flex-1 flex-col overflow-y-auto">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-[#242220] px-5 sm:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="flex h-7 w-7 items-center justify-center rounded border border-[#2a2723] bg-[#161513] text-[#cfc9bf] md:hidden"
              aria-label="Open history"
            >
              <Menu className="h-3.5 w-3.5" />
            </button>
            <span className="font-mono text-[11px] text-[#7a746c]">workspace / home</span>
          </div>

          <div>
            {isAuthenticated ? (
              <div className="inline-flex items-center gap-2 rounded-full border border-[#2c2925] bg-[linear-gradient(180deg,rgba(255,255,255,0.05)_0%,rgba(255,255,255,0.015)_100%)] px-3 py-1 font-mono text-[11px] text-[#cfc9bf] shadow-[inset_0_1px_0_rgba(255,255,255,0.07)]">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                <span className="max-w-[180px] truncate">{user?.email}</span>
              </div>
            ) : (
              <Link
                to="/login"
                className="inline-flex h-7 items-center rounded-[5px] border border-[#2c2925] bg-[linear-gradient(180deg,rgba(255,255,255,0.055)_0%,rgba(255,255,255,0.015)_100%)] px-3 text-xs font-medium text-[#e7e3dc] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors hover:border-[#423d37] hover:text-white"
              >
                Sign in
              </Link>
            )}
          </div>
        </header>

        <div className="flex flex-1 items-center justify-center px-5 pb-10 pt-2 sm:px-10">
          <div className="w-full max-w-3xl overflow-hidden rounded-xl border border-[#2b2824] bg-[#121110]/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.11),0_32px_90px_rgba(0,0,0,0.72)]">
            <div className="relative overflow-hidden border-b border-[#262421] bg-[linear-gradient(180deg,rgba(255,255,255,0.09)_0%,rgba(255,255,255,0.03)_65%,rgba(255,255,255,0.008)_100%)] px-8 py-6 sm:px-10 sm:py-7">
              <div className="pointer-events-none absolute -left-16 -top-20 h-44 w-96 rounded-full bg-white/[0.065] blur-2xl" />
              <div className="relative mb-2 inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.16em] text-[#9b958c]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#d97745]" />
                AST Indexing · Codebase Q&amp;A · Review Agent
              </div>
              <h1 className="relative text-2xl font-semibold tracking-[-0.03em] text-[#f5f2ec] sm:text-[34px]">
                Welcome to Repo Agent
              </h1>
            </div>

            <div className="relative bg-[radial-gradient(80%_60%_at_18%_0%,rgba(255,255,255,0.03),transparent_70%)] px-8 py-12 sm:px-10 sm:py-14">
              <p className="max-w-lg text-2xl font-normal leading-[1.35] tracking-[-0.02em] text-[#e7e3dc] sm:text-[29px]">
                Dive deeper into codebase by simply creating a project
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(true)}
                  className="inline-flex h-10 items-center gap-2 rounded-[6px] bg-[linear-gradient(180deg,#f5f2ec_0%,#e2ddd4_100%)] px-4 text-sm font-medium text-[#121110] shadow-[inset_0_1px_0_#ffffff,0_2px_12px_rgba(255,255,255,0.1)] transition-all hover:brightness-105 active:translate-y-px"
                >
                  <Plus className="h-4 w-4 stroke-[2.2]" />
                  create a project
                </button>

                {!isAuthenticated && (
                  <Link
                    to="/login"
                    className="inline-flex h-10 items-center rounded-[6px] border border-[#2c2925] bg-white/[0.02] px-4 text-xs font-medium text-[#9b958c] transition-colors hover:border-[#423d37] hover:text-[#f2efe9]"
                  >
                    Sign in to persist history
                  </Link>
                )}
              </div>

              <div className="mt-14 grid grid-cols-1 gap-5 border-t border-[#242220] pt-6 sm:grid-cols-3">
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#d97745]">
                    01 · AST Index
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#7a746c]">
                    Parses functions &amp; classes into a per-project FAISS index.
                  </p>
                </div>
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#d97745]">
                    02 · Code Chat
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#7a746c]">
                    Answers architecture questions with clickable line citations.
                  </p>
                </div>
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#d97745]">
                    03 · Review Diff
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#7a746c]">
                    Runs Retriever → Reviewer → Coder with side-by-side diffs.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </main>

      <Dialog open={modalOpen} onOpenChange={(next) => !creating && setModalOpen(next)}>
        <DialogContent className="border-[#2b2824] bg-[#161513] text-[#f2efe9] shadow-[inset_0_1px_0_rgba(255,255,255,0.1),0_24px_80px_rgba(0,0,0,0.8)] sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold tracking-[-0.01em] text-[#f5f2ec]">
              Create a project
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8c877f]">
              Enter a public GitHub repository URL to clone, parse, and build a local vector index.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreate} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="repo-url" className="text-xs font-medium text-[#cfc9bf]">
                GitHub Repository URL
              </label>
              <input
                id="repo-url"
                type="url"
                required
                disabled={creating}
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder="https://github.com/owner/repository"
                className="h-9 w-full rounded-[5px] border border-[#2d2a26] bg-[#100f0e] px-3 font-mono text-xs text-[#f2efe9] outline-none placeholder:text-[#5c5750] focus:border-[#d97745] disabled:opacity-60"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="project-name" className="text-xs font-medium text-[#cfc9bf]">
                Project Name <span className="text-[#6d6861]">(optional)</span>
              </label>
              <input
                id="project-name"
                type="text"
                disabled={creating}
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder={suggestedName || "Auto-detected from URL"}
                className="h-9 w-full rounded-[5px] border border-[#2d2a26] bg-[#100f0e] px-3 text-xs text-[#f2efe9] outline-none placeholder:text-[#5c5750] focus:border-[#d97745] disabled:opacity-60"
              />
            </div>

            {(creating || Object.keys(steps).length > 0) && (
              <div className="rounded-[5px] border border-[#262421] bg-[#100f0e] p-3">
                <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[#7a746c]">
                  Ingestion Pipeline
                </div>
                <ol className="space-y-2">
                  {INGEST_STEPS.map((step) => {
                    const st = steps[step.id] || "pending";
                    return (
                      <li key={step.id} className="flex items-center gap-2.5 text-xs">
                        <StepIcon status={st} />
                        <span className={st === "pending" ? "text-[#6d6861]" : "text-[#e7e3dc]"}>
                          {step.label}
                        </span>
                        {st !== "pending" && (
                          <span className="ml-auto font-mono text-[10px] text-[#8c877f]">{st}</span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}

            {createError && (
              <div className="rounded-[5px] border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                {createError}
              </div>
            )}

            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={creating}
                onClick={() => setModalOpen(false)}
                className="border border-[#2c2925] bg-[#1e1c1a] text-[#cfc9bf] hover:bg-[#262421]"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={creating || !repoUrl.trim()}
                className="bg-[linear-gradient(180deg,#f5f2ec_0%,#e2ddd4_100%)] text-[#121110] shadow-[inset_0_1px_0_#ffffff] hover:brightness-105"
              >
                {creating ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Indexing…
                  </>
                ) : (
                  <>
                    <Plus className="h-3.5 w-3.5" />
                    Create project
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export const Route = createFileRoute("/")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Repo Agent — AI code assistant for GitHub repos" },
      { name: "description", content: "Explore, ask questions about, and get AI code reviews for any GitHub repository." },
      { property: "og:title", content: "Repo Agent — AI code assistant for GitHub repos" },
      { property: "og:description", content: "Explore, ask questions about, and get AI code reviews for any GitHub repository." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: HomePage,
});
