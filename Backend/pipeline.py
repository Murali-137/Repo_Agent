import ast
import contextvars
import hashlib
import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Optional, TypedDict

import numpy as np
from fastapi import HTTPException, status
from langchain_community.vectorstores import FAISS
from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, START, StateGraph

from supabase_store import IGNORED_DIRS, settings

GITHUB_URL_RE = re.compile(r"^https://github\.com/([\w.-]+)/([\w.-]+?)(?:\.git)?/?$")
SKIP_FILES = {
    "package-lock.json", "bun.lock", "bun.lockb", "yarn.lock",
    "pnpm-lock.yaml", "poetry.lock", "Pipfile.lock", "Cargo.lock",
}
BINARY_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svg", ".bmp",
    ".pdf", ".zip", ".tar", ".gz", ".bz2", ".7z", ".rar",
    ".woff", ".woff2", ".ttf", ".eot", ".otf",
    ".mp3", ".mp4", ".wav", ".avi", ".mov", ".webm",
    ".pyc", ".pyo", ".so", ".dll", ".dylib", ".exe", ".bin",
    ".faiss", ".pkl", ".sqlite", ".db",
}
MAX_FILE_BYTES = 512 * 1024
CHUNK_LINES = 80
CHUNK_OVERLAP = 15

_ctx_repo_dir: contextvars.ContextVar[Path | None] = contextvars.ContextVar("repo_dir", default=None)
_ctx_vs_dir: contextvars.ContextVar[Path | None] = contextvars.ContextVar("vectorstore_dir", default=None)


class LocalHashEmbeddings(Embeddings):
    """Deterministic local n-gram hashing embeddings for FAISS."""

    def __init__(self, dim: int = 384) -> None:
        self.dim = dim

    def _embed(self, text: str) -> list[float]:
        vec = np.zeros(self.dim, dtype=np.float32)
        tokens = re.findall(r"[a-zA-Z_][a-zA-Z0-9_]*|\S", text.lower())
        if not tokens:
            return vec.tolist()
        for tok in tokens:
            digest = hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest()
            idx = int.from_bytes(digest[:4], "little") % self.dim
            vec[idx] += 1.0 if (digest[4] & 1) == 0 else -1.0
        norm = float(np.linalg.norm(vec))
        if norm > 0:
            vec /= norm
        return vec.tolist()

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [self._embed(t) for t in texts]

    def embed_query(self, text: str) -> list[float]:
        return self._embed(text)


def get_embeddings_for_provider(provider: Optional[str] = None) -> tuple[Embeddings, str]:
    chosen = provider or settings.active_llm_provider or "local"
    if chosen == "groq":
        return LocalHashEmbeddings(), "local"
    if chosen == "gemini" and settings.gemini_api_key:
        from langchain_google_genai import GoogleGenerativeAIEmbeddings

        return GoogleGenerativeAIEmbeddings(model=settings.gemini_embedding_model, google_api_key=settings.gemini_api_key), "gemini"
    if chosen == "openai" and settings.openai_api_key:
        from langchain_openai import OpenAIEmbeddings

        return OpenAIEmbeddings(model=settings.openai_embedding_model, api_key=settings.openai_api_key), "openai"
    return LocalHashEmbeddings(), "local"


def _get_llm():
    provider = settings.active_llm_provider
    if provider == "groq":
        from langchain_openai import ChatOpenAI

        return ChatOpenAI(
            model=settings.groq_model,
            api_key=settings.groq_api_key,
            base_url="https://api.groq.com/openai/v1",
            temperature=0.2,
        )
    if provider == "gemini":
        from langchain_google_genai import ChatGoogleGenerativeAI

        return ChatGoogleGenerativeAI(model=settings.gemini_model, google_api_key=settings.gemini_api_key, temperature=0.2)
    if provider == "openai":
        from langchain_openai import ChatOpenAI

        return ChatOpenAI(model=settings.openai_model, api_key=settings.openai_api_key, temperature=0.2)
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="No LLM API key configured. Set GROQ_API_KEY, GEMINI_API_KEY, or OPENAI_API_KEY in Backend/.env.",
    )


# ---------------- Ingestion (Clone -> Parse -> AST Chunk -> FAISS) ----------------


def validate_repo_url(url: str) -> tuple[str, str]:
    match = GITHUB_URL_RE.match(url.strip())
    if not match:
        raise ValueError("Invalid GitHub URL. Expected https://github.com/owner/repo")
    owner, repo = match.group(1), match.group(2)
    return f"https://github.com/{owner}/{repo}", repo


def clone_repository(repo_url: str, target_dir: Path) -> None:
    if target_dir.exists():
        shutil.rmtree(target_dir, ignore_errors=True)
    target_dir.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        ["git", "clone", "--depth", "1", repo_url, str(target_dir)],
        capture_output=True,
        text=True,
        timeout=120,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
    )
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "git clone failed").strip()
        shutil.rmtree(target_dir, ignore_errors=True)
        raise RuntimeError(f"Failed to clone repository: {err}")


@dataclass
class ParsedFile:
    path: str
    content: str


def parse_files(repo_dir: Path) -> list[ParsedFile]:
    documents: list[ParsedFile] = []
    base = repo_dir.resolve()
    for root, dirs, files in os.walk(base):
        dirs[:] = [d for d in dirs if d not in IGNORED_DIRS and not Path(root, d).is_symlink()]
        for fname in files:
            if fname in SKIP_FILES:
                continue
            fpath = Path(root) / fname
            if fpath.is_symlink() or fpath.suffix.lower() in BINARY_EXTENSIONS:
                continue
            try:
                if fpath.stat().st_size > MAX_FILE_BYTES:
                    continue
                raw = fpath.read_bytes()
                if b"\x00" in raw:
                    continue
                text = raw.decode("utf-8", errors="ignore")
                if text.strip():
                    documents.append(ParsedFile(path=fpath.relative_to(base).as_posix(), content=text))
            except Exception:
                continue
    return documents


def _chunk_python_ast(parsed: ParsedFile) -> list[Document]:
    lines = parsed.content.splitlines()
    try:
        tree = ast.parse(parsed.content)
    except SyntaxError:
        return []
    docs, seen = [], set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            start = getattr(node, "lineno", None)
            end = getattr(node, "end_lineno", None) or start
            if not start or not end or (start, end) in seen:
                continue
            seen.add((start, end))
            snippet = "\n".join(lines[start - 1 : end])
            if snippet.strip():
                docs.append(
                    Document(
                        page_content=f"# File: {parsed.path} ({node.name} L{start}-{end})\n{snippet}",
                        metadata={"path": parsed.path, "functionName": node.name, "startLine": int(start), "endLine": int(end)},
                    )
                )
    return docs


def _chunk_by_lines(parsed: ParsedFile) -> list[Document]:
    lines = parsed.content.splitlines()
    if not lines:
        return []
    docs = []
    step = max(1, CHUNK_LINES - CHUNK_OVERLAP)
    for start_idx in range(0, len(lines), step):
        end_idx = min(len(lines), start_idx + CHUNK_LINES)
        chunk_lines = lines[start_idx:end_idx]
        snippet = "\n".join(chunk_lines)
        if snippet.strip():
            symbol = "<module>"
            for line in chunk_lines[:8]:
                m = re.search(r"(?:export\s+)?(?:async\s+)?(?:function|class|def|interface|type)\s+([A-Za-z_][A-Za-z0-9_]*)", line)
                if m:
                    symbol = m.group(1)
                    break
            docs.append(
                Document(
                    page_content=f"// File: {parsed.path} ({symbol} L{start_idx + 1}-{end_idx})\n{snippet}",
                    metadata={"path": parsed.path, "functionName": symbol, "startLine": start_idx + 1, "endLine": end_idx},
                )
            )
        if end_idx >= len(lines):
            break
    return docs


def chunk_documents(parsed_files: list[ParsedFile]) -> list[Document]:
    chunks: list[Document] = []
    for pf in parsed_files:
        if pf.path.endswith(".py"):
            ast_docs = _chunk_python_ast(pf)
            if ast_docs:
                chunks.extend(ast_docs)
                continue
        chunks.extend(_chunk_by_lines(pf))
    if not chunks:
        chunks.append(
            Document(
                page_content="Repository contains no indexable text files.",
                metadata={"path": "README.md", "functionName": "<empty>", "startLine": 1, "endLine": 1},
            )
        )
    return chunks


def build_vectorstore(chunks: list[Document], target_vs_dir: Path) -> None:
    if target_vs_dir.exists():
        shutil.rmtree(target_vs_dir, ignore_errors=True)
    target_vs_dir.mkdir(parents=True, exist_ok=True)
    embeddings, provider_name = get_embeddings_for_provider()
    vectorstore = FAISS.from_documents(chunks, embeddings)
    vectorstore.save_local(str(target_vs_dir))
    (target_vs_dir / "provider.json").write_text(json.dumps({"provider": provider_name}, indent=2), encoding="utf-8")


def ingest_repository(
    repo_url: str,
    target_repo_dir: Path,
    target_vs_dir: Path,
    emit: Optional[Callable[[str, str, Optional[str]], None]] = None,
) -> None:
    def notify(step: str, step_status: str, error: Optional[str] = None) -> None:
        if emit:
            emit(step, step_status, error)

    for step, fn in [
        ("clone", lambda: clone_repository(validate_repo_url(repo_url)[0], target_repo_dir)),
        ("parse", lambda: parse_files(target_repo_dir)),
    ]:
        notify(step, "running")
        try:
            result = fn()
            notify(step, "done")
            if step == "parse":
                parsed = result
        except Exception as exc:
            notify(step, "failed", str(exc))
            raise

    notify("chunk", "running")
    try:
        chunks = chunk_documents(parsed)
        notify("chunk", "done")
    except Exception as exc:
        notify("chunk", "failed", str(exc))
        raise

    notify("index", "running")
    try:
        build_vectorstore(chunks, target_vs_dir)
        notify("index", "done")
    except Exception as exc:
        notify("index", "failed", str(exc))
        raise


# ---------------- LangGraph Agents (Chat & Code Review) ----------------


def _retrieve_chunks(vs_dir: Path, query: str, k: int = 6) -> tuple[list[dict[str, Any]], list[str]]:
    if not vs_dir.is_dir():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vector index not found for this project")
    provider = None
    pfile = vs_dir / "provider.json"
    if pfile.is_file():
        try:
            provider = json.loads(pfile.read_text(encoding="utf-8")).get("provider")
        except Exception:
            pass
    embeddings, _ = get_embeddings_for_provider(provider)
    vs = FAISS.load_local(str(vs_dir), embeddings, allow_dangerous_deserialization=True)
    docs = vs.similarity_search(query, k=k)
    chunks, texts, seen = [], [], set()
    for doc in docs:
        meta = doc.metadata or {}
        path = str(meta.get("path", "unknown"))
        start = int(meta.get("startLine", 1))
        end = int(meta.get("endLine", start))
        if (path, start, end) not in seen:
            seen.add((path, start, end))
            chunks.append({"path": path, "functionName": str(meta.get("functionName", "<module>")), "startLine": start, "endLine": end})
        texts.append(doc.page_content)
    return chunks, texts


def _extract_json(raw: str) -> dict[str, Any] | None:
    text = raw.strip()
    fence = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.DOTALL)
    if fence:
        text = fence.group(1)
    else:
        brace = re.search(r"(\{.*\})", text, re.DOTALL)
        if brace:
            text = brace.group(1)
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


class ChatState(TypedDict):
    question: str
    retrieved_chunks: list[dict[str, Any]]
    context_texts: list[str]
    answer: str
    citations: list[dict[str, Any]]


def _chat_retrieve(state: ChatState) -> dict[str, Any]:
    vs_dir = _ctx_vs_dir.get()
    assert vs_dir is not None
    chunks, texts = _retrieve_chunks(vs_dir, state["question"], k=6)
    return {"retrieved_chunks": chunks, "context_texts": texts}


def _chat_answer(state: ChatState) -> dict[str, Any]:
    llm = _get_llm()
    repo_dir = _ctx_repo_dir.get()
    chunks = state["retrieved_chunks"]
    context_block = "\n\n---\n\n".join(state["context_texts"])
    extra = ""
    if repo_dir and chunks:
        try:
            target = (repo_dir.resolve() / chunks[0]["path"]).resolve()
            target.relative_to(repo_dir.resolve())
            if target.is_file():
                extra = f"\n\nAdditional excerpt from `{chunks[0]['path']}`:\n```\n{target.read_text(encoding='utf-8', errors='ignore')[:2000]}\n```"
        except Exception:
            pass

    sys_msg = (
        "You are Repo Agent, an expert software engineer answering questions about a GitHub repository.\n"
        "Return ONLY valid JSON: {\"answer\": \"<markdown>\", \"citations\": [{\"path\": \"...\", \"startLine\": 1, \"endLine\": 10}]}"
    )
    resp = llm.invoke([SystemMessage(content=sys_msg), HumanMessage(content=f"Question:\n{state['question']}\n\nRetrieved Code:\n{context_block}{extra}")])
    raw = resp.content if isinstance(resp.content, str) else str(resp.content)
    parsed = _extract_json(raw)
    answer = parsed["answer"] if parsed and isinstance(parsed.get("answer"), str) else raw
    raw_cites = parsed.get("citations", []) if parsed and isinstance(parsed.get("citations"), list) else []
    citations = [
        {"path": str(c["path"]), "startLine": max(1, int(c.get("startLine", 1))), "endLine": max(max(1, int(c.get("startLine", 1))), int(c.get("endLine", 1)))}
        for c in raw_cites if isinstance(c, dict) and c.get("path")
    ] or [{"path": c["path"], "startLine": c["startLine"], "endLine": c["endLine"]} for c in chunks[:3]]
    return {"answer": answer, "citations": citations}


_CHAT_GRAPH = (
    StateGraph(ChatState)
    .add_node("retrieve", _chat_retrieve)
    .add_node("answer", _chat_answer)
    .add_edge(START, "retrieve")
    .add_edge("retrieve", "answer")
    .add_edge("answer", END)
    .compile()
)


def run_chat(repo_dir: Path, vectorstore_dir: Path, question: str) -> dict[str, Any]:
    tok_r, tok_v = _ctx_repo_dir.set(repo_dir), _ctx_vs_dir.set(vectorstore_dir)
    try:
        res = _CHAT_GRAPH.invoke({"question": question, "retrieved_chunks": [], "context_texts": [], "answer": "", "citations": []})
        return {"answer": res["answer"], "citations": res["citations"], "retrievedChunks": res["retrieved_chunks"]}
    finally:
        _ctx_repo_dir.reset(tok_r)
        _ctx_vs_dir.reset(tok_v)


class ReviewState(TypedDict):
    path: str
    original_code: str
    current_code: str
    retrieved_chunks: list[dict[str, Any]]
    context_texts: list[str]
    attempt: int
    max_attempts: int
    initial_issues: list[dict[str, Any]]
    initial_explanation: str
    latest_approved: bool
    latest_issues: list[dict[str, Any]]
    latest_explanation: str


def _review_retrieve(state: ReviewState) -> dict[str, Any]:
    vs_dir = _ctx_vs_dir.get()
    assert vs_dir is not None
    chunks, texts = _retrieve_chunks(vs_dir, f"{state['path']}\n{state['original_code'][:1200]}", k=5)
    return {"retrieved_chunks": chunks, "context_texts": texts}


def _review_check(state: ReviewState) -> dict[str, Any]:
    llm = _get_llm()
    numbered = "\n".join(f"{i + 1}: {l}" for i, l in enumerate(state["current_code"].splitlines()))
    sys_msg = (
        "You are a senior code Reviewer. Inspect the file for bugs, security issues, crashes, and maintainability.\n"
        "Return ONLY valid JSON: {\"approved\": true|false, \"explanation\": \"<short summary>\", \"issues\": [{\"line\": 1, \"severity\": \"error|warning|style\", \"message\": \"...\"}]}"
    )
    user_msg = f"File: {state['path']}\nAttempt: {state['attempt']}/{state['max_attempts']}\n\nCode:\n```\n{numbered}\n```\n\nContext:\n" + "\n---\n".join(state["context_texts"])
    resp = llm.invoke([SystemMessage(content=sys_msg), HumanMessage(content=user_msg)])
    parsed = _extract_json(resp.content if isinstance(resp.content, str) else str(resp.content)) or {}
    issues = []
    for item in (parsed.get("issues") if isinstance(parsed.get("issues"), list) else []):
        if isinstance(item, dict) and item.get("message"):
            sev = str(item.get("severity", "warning")).lower()
            issues.append({"line": max(1, int(item.get("line", 1))), "severity": sev if sev in {"error", "warning", "style"} else "warning", "message": str(item["message"])})
    approved = bool(parsed.get("approved", len(issues) == 0))
    if not issues:
        approved = True
    elif any(i["severity"] in {"error", "warning"} for i in issues):
        approved = False
    explanation = str(parsed.get("explanation") or ("The Reviewer approved this file." if approved else "Found issues to fix."))
    updates: dict[str, Any] = {"latest_approved": approved, "latest_issues": issues, "latest_explanation": explanation}
    if state["attempt"] == 1:
        updates["initial_issues"] = issues
        updates["initial_explanation"] = explanation
    return updates


def _review_fix(state: ReviewState) -> dict[str, Any]:
    llm = _get_llm()
    issues_txt = "\n".join(f"- Line {i['line']} [{i['severity']}]: {i['message']}" for i in state["latest_issues"])
    resp = llm.invoke([
        SystemMessage(content='You are an expert Coder. Return ONLY valid JSON: {"fixedCode": "<complete updated file content>"}'),
        HumanMessage(content=f"File: {state['path']}\n\nIssues:\n{issues_txt}\n\nCode:\n```\n{state['current_code']}\n```"),
    ])
    parsed = _extract_json(resp.content if isinstance(resp.content, str) else str(resp.content))
    fixed = parsed["fixedCode"] if parsed and isinstance(parsed.get("fixedCode"), str) and parsed["fixedCode"].strip() else state["current_code"]
    return {"current_code": fixed, "attempt": state["attempt"] + 1}


_REVIEW_GRAPH = (
    StateGraph(ReviewState)
    .add_node("retriever", _review_retrieve)
    .add_node("reviewer", _review_check)
    .add_node("coder", _review_fix)
    .add_edge(START, "retriever")
    .add_edge("retriever", "reviewer")
    .add_conditional_edges("reviewer", lambda s: "done" if (s["latest_approved"] or s["attempt"] >= s["max_attempts"]) else "coder", {"coder": "coder", "done": END})
    .add_edge("coder", "reviewer")
    .compile()
)


def run_review(repo_dir: Path, vectorstore_dir: Path, path: str, code: str) -> dict[str, Any]:
    tok_r, tok_v = _ctx_repo_dir.set(repo_dir), _ctx_vs_dir.set(vectorstore_dir)
    try:
        res = _REVIEW_GRAPH.invoke({
            "path": path, "original_code": code, "current_code": code,
            "retrieved_chunks": [], "context_texts": [], "attempt": 1, "max_attempts": 3,
            "initial_issues": [], "initial_explanation": "", "latest_approved": True, "latest_issues": [], "latest_explanation": "",
        })
        return {
            "approved": res["latest_approved"] and res["current_code"] == res["original_code"],
            "issues": res["initial_issues"],
            "fixedCode": res["current_code"],
            "explanation": res["initial_explanation"] or res["latest_explanation"],
            "iterations": res["attempt"],
            "retrievedChunks": res["retrieved_chunks"],
        }
    finally:
        _ctx_repo_dir.reset(tok_r)
        _ctx_vs_dir.reset(tok_v)
