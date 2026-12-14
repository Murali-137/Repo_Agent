import { Link } from "@tanstack/react-router";
import { usePanelRef } from "react-resizable-panels";
import {
  ArrowLeft,
  Check,
  Circle,
  ExternalLink,
  GitBranch,
  Loader2,
  LogIn,
  PanelLeft,
  PanelRight,
  User,
  X,
} from "lucide-react";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { INGEST_STEPS, USE_MOCK } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { AppProvider, useApp } from "./AppProvider";
import { FileExplorer } from "./FileExplorer";
import { EditorPanel } from "./EditorPanel";
import { ChatPanel } from "./ChatPanel";

function toggle(ref) {
  const p = ref.current;
  if (!p) return;
  p.isCollapsed() ? p.expand() : p.collapse();
}

function StepIcon({ status }) {
  if (status === "running") return <Loader2 className="h-3 w-3 animate-spin text-primary" />;
  if (status === "done") return <Check className="h-3 w-3 text-success" />;
  if (status === "failed") return <X className="h-3 w-3 text-destructive" />;
  return <Circle className="h-3 w-3 text-muted-foreground" />;
}

function TopBar() {
  const { project, repoUrl, status, steps } = useApp();
  const { isAuthenticated, user } = useAuth();
  const showSteps = status === "ingesting" && Object.keys(steps).length > 0;

  return (
    <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-panel px-3">
      <div className="flex min-w-0 items-center gap-3">
        <Link
          to="/"
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/60 hover:bg-accent"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Projects
        </Link>

        <div className="flex min-w-0 items-center gap-2 text-xs">
          <GitBranch className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="truncate font-semibold text-foreground">{project?.name || "Loading project…"}</span>
          {repoUrl && (
            <a
              href={repoUrl}
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-1 truncate font-mono text-[11px] text-muted-foreground hover:text-primary md:inline-flex"
              title={repoUrl}
            >
              <span className="max-w-[280px] truncate">{repoUrl.replace(/^https?:\/\//, "")}</span>
              <ExternalLink className="h-3 w-3 shrink-0" />
            </a>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-3">
        {showSteps && (
          <div className="flex items-center gap-3 text-xs">
            {INGEST_STEPS.map((s, i) => (
              <div key={s.id} className="flex items-center gap-1.5">
                {i > 0 && <span className="h-px w-3 bg-border" />}
                <StepIcon status={steps[s.id] || "pending"} />
                <span className={steps[s.id] ? "text-foreground" : "text-muted-foreground"}>{s.label}</span>
              </div>
            ))}
          </div>
        )}
        {isAuthenticated ? (
          <div className="flex items-center gap-1.5 rounded-sm border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground">
            <User className="h-3 w-3 text-success" />
            <span className="max-w-[150px] truncate">{user?.email}</span>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="hidden rounded-sm border border-warning/30 bg-warning/10 px-2 py-0.5 text-[11px] text-warning sm:inline-block">
              Guest session · not saved
            </span>
            <Link
              to="/login"
              className="inline-flex h-7 items-center gap-1 rounded-sm bg-primary px-2.5 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              <LogIn className="h-3 w-3" />
              Sign In
            </Link>
          </div>
        )}
      </div>
    </header>
  );
}

export function Workspace({ projectId }) {
  const left = usePanelRef();
  const right = usePanelRef();
  return (
    <AppProvider projectId={projectId}>
      <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
        <TopBar />
        <ResizablePanelGroup orientation="horizontal" className="flex-1">
          <ResizablePanel panelRef={left} defaultSize="20%" minSize="12%" collapsible collapsedSize="0%">
            <FileExplorer />
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel defaultSize="50%" minSize="25%">
            <EditorPanel />
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel panelRef={right} defaultSize="30%" minSize="18%" collapsible collapsedSize="0%">
            <ChatPanel />
          </ResizablePanel>
        </ResizablePanelGroup>
        <footer className="flex h-6 shrink-0 items-center justify-between border-t border-border bg-panel px-2.5 font-mono text-[10px] text-muted-foreground">
          <button onClick={() => toggle(left)} className="flex items-center gap-1 hover:text-foreground">
            <PanelLeft className="h-3 w-3" /> Explorer
          </button>
          <span>Repo Agent · {USE_MOCK ? "mock" : "live"}</span>
          <button onClick={() => toggle(right)} className="flex items-center gap-1 hover:text-foreground">
            Agent <PanelRight className="h-3 w-3" />
          </button>
        </footer>
      </div>
    </AppProvider>
  );
}
