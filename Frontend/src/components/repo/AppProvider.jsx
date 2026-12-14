import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import * as api from "@/lib/api";

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

let uid = 0;
const nextId = () => `m${++uid}`;

/**
 * Tab: { path, content, original }
 * Message: { id, role: "user"|"assistant", content, citations?, retrievedChunks?, review?, error? }
 */
export function AppProvider({ projectId, children }) {
  const [project, setProject] = useState(null);
  const [repoUrl, setRepoUrl] = useState("");
  const [status, setStatus] = useState("loading"); // loading | ingesting | ready | error
  const [errorMessage, setErrorMessage] = useState(null);
  const [steps, setSteps] = useState({});
  const [tree, setTree] = useState(null);
  const [tabs, setTabs] = useState([]);
  const [activePath, setActivePath] = useState(null);
  const [highlight, setHighlight] = useState(null);
  const [messages, setMessages] = useState([]);
  const [thinking, setThinking] = useState(false);
  const [reviewRun, setReviewRun] = useState(null);
  const [diff, setDiff] = useState(null);
  const [view, setView] = useState("editor");
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  useEffect(() => {
    if (!projectId) return;
    let active = true;

    // Reset all per-project workspace state when switching projects
    setProject(null);
    setRepoUrl("");
    setStatus("loading");
    setErrorMessage(null);
    setSteps({});
    setTree(null);
    setTabs([]);
    setActivePath(null);
    setHighlight(null);
    setMessages([]);
    setThinking(false);
    setReviewRun(null);
    setDiff(null);
    setView("editor");

    (async () => {
      try {
        const meta = await api.getProject(projectId);
        if (!active) return;
        setProject(meta);
        setRepoUrl(meta.repo_url || "");
        if (meta.status === "failed") {
          setStatus("error");
          setErrorMessage(meta.error_message || "Project ingestion failed");
          return;
        }
        if (meta.status === "ingesting") {
          setStatus("ingesting");
          return;
        }
        const treeData = await api.getTree(projectId);
        if (!active) return;
        setTree(treeData);
        setStatus("ready");
      } catch (err) {
        if (!active) return;
        setStatus("error");
        setErrorMessage(err?.message || "Failed to load project");
        toast.error(err?.message || "Failed to load project");
      }
    })();

    return () => {
      active = false;
    };
  }, [projectId]);

  const openFile = useCallback(
    async (path, lines) => {
      if (!projectId) return;
      if (!tabsRef.current.find((t) => t.path === path)) {
        try {
          const content = await api.getFile(projectId, path);
          setTabs((t) => (t.find((x) => x.path === path) ? t : [...t, { path, content, original: content }]));
        } catch (err) {
          toast.error(err.message);
          return;
        }
      }
      setActivePath(path);
      setView("editor");
      setHighlight(lines ? { path, ...lines, key: Date.now() } : null);
    },
    [projectId],
  );

  const closeTab = (path) => {
    setTabs((t) => {
      const next = t.filter((x) => x.path !== path);
      if (activePath === path) setActivePath(next.at(-1)?.path ?? null);
      return next;
    });
  };

  const updateContent = (path, content) =>
    setTabs((t) => t.map((x) => (x.path === path ? { ...x, content } : x)));
  const resetFile = (path) => setTabs((t) => t.map((x) => (x.path === path ? { ...x, content: x.original } : x)));

  const ask = async (question) => {
    if (!projectId) return;
    setMessages((m) => [...m, { id: nextId(), role: "user", content: question }]);
    setThinking(true);
    try {
      const r = await api.chat(projectId, question);
      setMessages((m) => [
        ...m,
        {
          id: nextId(),
          role: "assistant",
          content: r.answer,
          citations: r.citations,
          retrievedChunks: r.retrievedChunks,
        },
      ]);
    } catch (err) {
      setMessages((m) => [...m, { id: nextId(), role: "assistant", content: err.message, error: true }]);
    } finally {
      setThinking(false);
    }
  };

  const review = async () => {
    if (!projectId) return;
    const tab = tabs.find((t) => t.path === activePath);
    if (!tab || reviewRun) return;
    const original = tab.content;
    setMessages((m) => [...m, { id: nextId(), role: "user", content: `Review \`${tab.path}\`` }]);
    setReviewRun({ attempt: 1, maxAttempts: 3, stages: { Retriever: "pending", Reviewer: "pending", Coder: "pending" } });
    try {
      const r = await api.reviewCode(projectId, tab.path, original, (e) =>
        setReviewRun((run) => ({
          attempt: e.attempt,
          maxAttempts: e.maxAttempts,
          stages:
            e.attempt !== run.attempt
              ? { Retriever: "pending", Reviewer: "pending", Coder: "pending", [e.stage]: e.status }
              : { ...run.stages, [e.stage]: e.status },
        })),
      );
      setMessages((m) => [
        ...m,
        {
          id: nextId(),
          role: "assistant",
          content: r.explanation,
          retrievedChunks: r.retrievedChunks,
          review: { ...r, path: tab.path, original },
        },
      ]);
    } catch (err) {
      toast.error("Review failed", { description: err.message });
    } finally {
      setReviewRun(null);
    }
  };

  const showDiff = (rv) => {
    setDiff({ path: rv.path, original: rv.original, fixed: rv.fixedCode });
    setActivePath(rv.path);
    setView("diff");
  };
  const applyFix = () => {
    updateContent(diff.path, diff.fixed);
    setDiff(null);
    setView("editor");
    toast.success("Fix applied");
  };
  const dismissDiff = () => {
    setDiff(null);
    setView("editor");
  };

  const value = {
    projectId,
    project,
    repoUrl,
    status,
    errorMessage,
    steps,
    tree,
    tabs,
    activePath,
    setActivePath,
    openFile,
    closeTab,
    updateContent,
    resetFile,
    highlight,
    messages,
    thinking,
    ask,
    review,
    reviewRun,
    diff,
    view,
    setView,
    showDiff,
    applyFix,
    dismissDiff,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
