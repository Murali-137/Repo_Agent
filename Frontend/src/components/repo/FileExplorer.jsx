import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FileCode, FileText, Folder, FolderOpen, Search } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useApp } from "./AppProvider";

function fileIcon(name) {
  if (name.endsWith(".py")) return <FileCode className="h-3.5 w-3.5 shrink-0 text-chart-4" />;
  if (name.endsWith(".md")) return <FileText className="h-3.5 w-3.5 shrink-0 text-primary" />;
  return <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />;
}

function filterTree(nodes, q) {
  if (!q) return nodes;
  return nodes
    .map((n) => (n.type === "dir" ? { ...n, children: filterTree(n.children, q) } : n))
    .filter((n) => (n.type === "dir" ? n.children.length > 0 : n.path.toLowerCase().includes(q)));
}

function Node({ node, depth, forceOpen }) {
  const { activePath, openFile } = useApp();
  const [open, setOpen] = useState(depth < 1);
  const pad = { paddingLeft: 8 + depth * 12 };
  if (node.type === "file") {
    const active = activePath === node.path;
    return (
      <button
        onClick={() => openFile(node.path)}
        style={pad}
        className={`flex w-full items-center gap-1.5 py-0.5 pr-2 text-left text-xs hover:bg-accent ${active ? "bg-accent text-foreground" : "text-muted-foreground"}`}
      >
        <span className="w-3" />
        {fileIcon(node.name)}
        <span className="truncate">{node.name}</span>
      </button>
    );
  }
  const isOpen = forceOpen || open;
  return (
    <div>
      <button onClick={() => setOpen(!isOpen)} style={pad} className="flex w-full items-center gap-1.5 py-0.5 pr-2 text-left text-xs text-foreground hover:bg-accent">
        {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        {isOpen ? <FolderOpen className="h-3.5 w-3.5 text-chart-5" /> : <Folder className="h-3.5 w-3.5 text-chart-5" />}
        <span className="truncate">{node.name}</span>
      </button>
      {isOpen && node.children.map((c) => <Node key={c.path} node={c} depth={depth + 1} forceOpen={forceOpen} />)}
    </div>
  );
}

export function FileExplorer() {
  const { tree, status } = useApp();
  const [q, setQ] = useState("");
  const filtered = useMemo(() => (tree ? filterTree(tree, q.toLowerCase()) : []), [tree, q]);
  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Explorer</div>
      <div className="relative px-2 pb-2">
        <Search className="absolute left-4 top-1.5 h-3 w-3 text-muted-foreground" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search files"
          className="h-6 w-full rounded-sm border border-input bg-background pl-6 pr-2 text-xs outline-none focus:border-primary"
        />
      </div>
      <div className="flex-1 overflow-auto pb-2">
        {status === "loading" || status === "ingesting" || (status === "ready" && !tree) ? (
          <div className="space-y-1.5 px-3">
            {[70, 50, 60, 80, 45, 65, 55].map((w, i) => (
              <Skeleton key={i} className="h-3.5 bg-accent" style={{ width: `${w}%`, marginLeft: (i % 3) * 10 }} />
            ))}
          </div>
        ) : tree ? (
          filtered.length ? filtered.map((n) => <Node key={n.path} node={n} depth={0} forceOpen={!!q} />) : <p className="px-3 text-xs text-muted-foreground">No matching files</p>
        ) : (
          <p className="px-3 text-xs text-muted-foreground">No repository loaded.</p>
        )}
      </div>
    </div>
  );
}
