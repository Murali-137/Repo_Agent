import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { Check, CheckCircle2, ChevronRight, Circle, GitCompare, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useApp } from "./AppProvider";

const EXAMPLES = [
  "How does authentication work in this repo?",
  "How is task pagination implemented?",
  "Give me an overview of the app structure",
];

const SEV = {
  error: "bg-destructive/20 text-destructive",
  warning: "bg-warning/20 text-warning",
  style: "bg-primary/20 text-primary",
};

const STAGES = [
  { id: "Retriever", desc: "Finding related code" },
  { id: "Reviewer", desc: "Checking for issues" },
  { id: "Coder", desc: "Writing a fix" },
];

function Typing() {
  return (
    <div className="flex w-fit items-center gap-1 rounded-md bg-accent px-3 py-2">
      {[0, 150, 300].map((d) => (
        <span key={d} className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground" style={{ animationDelay: `${d}ms` }} />
      ))}
    </div>
  );
}

function AgentTimeline({ run }) {
  return (
    <div className="rounded-md border border-border bg-background p-3">
      <div className="mb-2 flex justify-between text-xs">
        <span className="font-medium">Reviewing…</span>
        <span className="font-mono text-muted-foreground">Attempt {run.attempt} of {run.maxAttempts}</span>
      </div>
      <ol className="space-y-2">
        {STAGES.map((s) => {
          const st = run.stages[s.id];
          return (
            <li key={s.id} className="flex items-center gap-2 text-xs">
              {st === "running" ? <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" /> : st === "done" ? <Check className="h-3.5 w-3.5 text-success" /> : <Circle className="h-3.5 w-3.5 text-muted-foreground" />}
              <span className={st === "pending" ? "text-muted-foreground" : ""}>{s.id}</span>
              <span className="text-muted-foreground">· {s.desc}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function ChatMessage({ message: m }) {
  const { openFile, showDiff } = useApp();
  const [openContext, setOpenContext] = useState(false);

  if (m.role === "user") {
    return (
      <div className="ml-auto w-fit max-w-[85%] rounded-md bg-primary px-3 py-2 text-xs text-primary-foreground">
        <ReactMarkdown>{m.content}</ReactMarkdown>
      </div>
    );
  }

  return (
    <div className={`max-w-[95%] rounded-md bg-accent px-3 py-2 text-xs ${m.error ? "text-destructive" : ""}`}>
      <div className="md">
        <ReactMarkdown>{m.content}</ReactMarkdown>
      </div>
      {m.citations?.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {m.citations.map((c, i) => (
            <button
              key={i}
              onClick={() => openFile(c.path, { startLine: c.startLine, endLine: c.endLine })}
              className="rounded-sm border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-primary hover:border-primary"
            >
              {c.path}:{c.startLine}-{c.endLine}
            </button>
          ))}
        </div>
      )}
      {m.review && (
        m.review.approved ? (
          <div className="mt-2 flex items-center gap-2 rounded-sm bg-success/15 px-2 py-1.5 text-xs text-success">
            <CheckCircle2 className="h-4 w-4" /> No issues found
          </div>
        ) : (
          <div className="mt-2 space-y-1.5">
            <ul className="space-y-1">
              {m.review.issues.map((i, n) => (
                <li key={n} className="flex items-start gap-2 text-xs">
                  <span className={`rounded-sm px-1.5 py-px text-[10px] font-medium uppercase ${SEV[i.severity]}`}>{i.severity}</span>
                  <button onClick={() => openFile(m.review.path, { startLine: i.line, endLine: i.line })} className="font-mono text-[10px] text-primary">
                    L{i.line}
                  </button>
                  <span className="flex-1">{i.message}</span>
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-muted-foreground">Resolved in {m.review.iterations} iteration(s).</p>
            <Button size="sm" className="h-6 rounded-sm text-xs" onClick={() => showDiff(m.review)}>
              <GitCompare className="h-3 w-3" /> View diff
            </Button>
          </div>
        )
      )}
      {m.retrievedChunks?.length > 0 && (
        <div className="mt-2 border-t border-border pt-1.5">
          <button onClick={() => setOpenContext(!openContext)} className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
            <ChevronRight className={`h-3 w-3 transition-transform ${openContext ? "rotate-90" : ""}`} /> Retrieved context ({m.retrievedChunks.length})
          </button>
          {openContext && (
            <ul className="mt-1 space-y-0.5">
              {m.retrievedChunks.map((k, i) => (
                <li key={i}>
                  <button onClick={() => openFile(k.path, { startLine: k.startLine, endLine: k.endLine })} className="flex w-full gap-2 font-mono text-[10px] text-muted-foreground hover:text-foreground">
                    <span className="truncate">{k.path}</span>
                    <span className="text-chart-4">{k.functionName}</span>
                    <span className="ml-auto">L{k.startLine}-{k.endLine}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatPanel() {
  const { messages, thinking, ask, reviewRun, status } = useApp();
  const [text, setText] = useState("");
  const endRef = useRef(null);
  const ready = status === "ready";
  useEffect(() => endRef.current?.scrollIntoView({ behavior: "smooth" }), [messages, thinking, reviewRun]);

  const send = (q) => {
    if (!q.trim() || thinking || !ready) return;
    ask(q.trim());
    setText("");
  };

  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Agent</div>
      <div className="flex-1 space-y-3 overflow-auto px-3 pb-3">
        {!messages.length && !reviewRun && (
          <div className="pt-8 text-center">
            <p className="text-xs text-muted-foreground">{ready ? "Ask anything about this repository" : "Process a repository to start chatting"}</p>
            <div className="mt-3 flex flex-col gap-1.5">
              {EXAMPLES.map((q) => (
                <button key={q} disabled={!ready} onClick={() => send(q)} className="rounded-sm border border-border px-2 py-1.5 text-left text-xs text-foreground hover:border-primary disabled:opacity-40">
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <ChatMessage key={m.id} message={m} />
        ))}
        {thinking && <Typing />}
        {reviewRun && <AgentTimeline run={reviewRun} />}
        <div ref={endRef} />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
        className="flex gap-2 border-t border-border p-2"
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={!ready}
          placeholder={ready ? "Ask about the code…" : "No repository loaded"}
          className="h-8 flex-1 rounded-sm border border-input bg-background px-2 text-xs outline-none focus:border-primary disabled:opacity-50"
        />
        <button type="submit" disabled={!ready || thinking || !text.trim()} aria-label="Send" className="flex h-8 w-8 items-center justify-center rounded-sm bg-primary text-primary-foreground disabled:opacity-40">
          <Send className="h-3.5 w-3.5" />
        </button>
      </form>
    </div>
  );
}
