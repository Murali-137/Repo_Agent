import { useEffect, useRef } from "react";
import { Link } from "@tanstack/react-router";
import Editor, { DiffEditor } from "@monaco-editor/react";
import { AlertCircle, ArrowLeft, Check, GitBranch, GitCompare, Loader2, RotateCcw, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useApp } from "./AppProvider";

const langOf = (p) => {
  if (p.endsWith(".py")) return "python";
  if (p.endsWith(".ts") || p.endsWith(".tsx")) return "typescript";
  if (p.endsWith(".js") || p.endsWith(".jsx") || p.endsWith(".mjs")) return "javascript";
  if (p.endsWith(".md")) return "markdown";
  if (p.endsWith(".json")) return "json";
  if (p.endsWith(".css")) return "css";
  if (p.endsWith(".html")) return "html";
  if (p.endsWith(".yml") || p.endsWith(".yaml")) return "yaml";
  if (p.endsWith(".sql")) return "sql";
  if (p.endsWith(".sh")) return "shell";
  return "plaintext";
};

const editorOptions = {
  fontFamily: "'JetBrains Mono', monospace",
  fontSize: 13,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  automaticLayout: true,
};

function EmptyState({ status, errorMessage }) {
  if (status === "error") {
    return (
      <div className="flex h-full items-center justify-center bg-background px-6">
        <div className="max-w-md text-center">
          <AlertCircle className="mx-auto h-10 w-10 text-destructive/80" />
          <h1 className="mt-3 text-base font-semibold text-foreground">Unable to open project</h1>
          <p className="mt-2 text-xs text-muted-foreground">
            {errorMessage || "The project could not be loaded or ingestion failed."}
          </p>
          <Link
            to="/"
            className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Projects
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full items-center justify-center bg-background px-6">
      <div className="max-w-sm text-center">
        {status === "loading" || status === "ingesting" ? (
          <>
            <Loader2 className="mx-auto h-9 w-9 animate-spin text-primary/80" />
            <h1 className="mt-3 text-sm font-semibold text-foreground">
              {status === "ingesting" ? "Indexing repository…" : "Loading workspace…"}
            </h1>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Fetching repository metadata and file tree.
            </p>
          </>
        ) : (
          <>
            <GitBranch className="mx-auto h-10 w-10 text-muted-foreground/50" />
            <h1 className="mt-3 text-base font-semibold">No file open</h1>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Select a file from the Explorer or ask the Agent a question.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Tabs() {
  const { tabs, activePath, setActivePath, closeTab, view, setView, diff } = useApp();
  return (
    <div className="flex h-9 shrink-0 overflow-x-auto border-b border-border bg-panel">
      {tabs.map((t) => {
        const active = view === "editor" && t.path === activePath;
        const dirty = t.content !== t.original;
        return (
          <div
            key={t.path}
            onClick={() => {
              setActivePath(t.path);
              setView("editor");
            }}
            className={`group flex cursor-pointer items-center gap-2 border-r border-border px-3 text-xs ${active ? "border-t-2 border-t-primary bg-background text-foreground" : "text-muted-foreground"}`}
          >
            <span className="whitespace-nowrap">{t.path.split("/").pop()}</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                closeTab(t.path);
              }}
              className="flex h-4 w-4 items-center justify-center rounded-sm hover:bg-accent"
              aria-label="Close tab"
            >
              {dirty ? <span className="h-2 w-2 rounded-full bg-foreground group-hover:hidden" /> : null}
              <X className={`h-3 w-3 ${dirty ? "hidden group-hover:block" : ""}`} />
            </button>
          </div>
        );
      })}
      {diff && (
        <div
          onClick={() => setView("diff")}
          className={`flex cursor-pointer items-center gap-2 border-r border-border px-3 text-xs ${view === "diff" ? "border-t-2 border-t-primary bg-background text-foreground" : "text-muted-foreground"}`}
        >
          <GitCompare className="h-3 w-3" /> Diff: {diff.path.split("/").pop()}
        </div>
      )}
    </div>
  );
}

function CodeView({ tab }) {
  const { updateContent, highlight } = useApp();
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const decoRef = useRef(null);

  const applyHighlight = () => {
    const ed = editorRef.current;
    const m = monacoRef.current;
    if (!ed || !m) return;
    decoRef.current?.clear();
    if (highlight && highlight.path === tab.path) {
      decoRef.current = ed.createDecorationsCollection([
        { range: new m.Range(highlight.startLine, 1, highlight.endLine, 1), options: { isWholeLine: true, className: "citation-line" } },
      ]);
      ed.revealLinesInCenter(highlight.startLine, highlight.endLine);
    }
  };
  useEffect(applyHighlight, [highlight, tab.path]);

  return (
    <Editor
      path={tab.path}
      value={tab.content}
      language={langOf(tab.path)}
      theme="vs-dark"
      options={editorOptions}
      onChange={(v) => updateContent(tab.path, v ?? "")}
      onMount={(ed, m) => {
        editorRef.current = ed;
        monacoRef.current = m;
        applyHighlight();
      }}
    />
  );
}

function DiffView() {
  const { diff, applyFix, dismissDiff } = useApp();
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border px-3 text-xs">
        <span className="text-muted-foreground">Your code ← → Suggested fix</span>
        <div className="flex gap-2">
          <Button size="sm" className="h-6 rounded-sm text-xs" onClick={applyFix}>
            <Check className="h-3 w-3" /> Apply fix
          </Button>
          <Button size="sm" variant="secondary" className="h-6 rounded-sm text-xs" onClick={dismissDiff}>
            Dismiss
          </Button>
        </div>
      </div>
      <div className="flex-1">
        <DiffEditor
          original={diff.original}
          modified={diff.fixed}
          language={langOf(diff.path)}
          theme="vs-dark"
          options={{ ...editorOptions, readOnly: true, renderSideBySide: true, useInlineViewWhenSpaceIsLimited: false }}
        />
      </div>
    </div>
  );
}

export function EditorPanel() {
  const { tabs, activePath, view, diff, review, resetFile, reviewRun, status, errorMessage } = useApp();
  const tab = tabs.find((t) => t.path === activePath);
  if (status !== "ready" && !tabs.length) return <EmptyState status={status} errorMessage={errorMessage} />;
  return (
    <div className="flex h-full flex-col bg-background">
      <Tabs />
      {view === "diff" && diff ? (
        <DiffView />
      ) : tab ? (
        <>
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3">
            <span className="mr-auto truncate font-mono text-xs text-muted-foreground">{tab.path}</span>
            <Button size="sm" variant="secondary" className="h-6 rounded-sm text-xs" onClick={() => resetFile(tab.path)} disabled={tab.content === tab.original}>
              <RotateCcw className="h-3 w-3" /> Reset file
            </Button>
            <Button size="sm" className="h-6 rounded-sm text-xs" onClick={review} disabled={!!reviewRun}>
              <Sparkles className="h-3 w-3" /> Review my code
            </Button>
          </div>
          <div className="flex-1">
            <CodeView tab={tab} />
          </div>
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">Select a file from the explorer to open it.</div>
      )}
    </div>
  );
}
