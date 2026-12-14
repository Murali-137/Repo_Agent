import { getGuestSessionId, supabase } from "./auth";

/**
 * RepoReviewer data layer. Every backend call lives here.
 * Set VITE_USE_MOCK="false" to hit a real backend at VITE_API_URL.
 */

export const USE_MOCK = (import.meta.env.VITE_USE_MOCK ?? "true") !== "false";
export const API_URL = (import.meta.env.VITE_API_URL || "http://localhost:8000").replace(/\/$/, "");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** @typedef {"pending"|"running"|"done"|"failed"} StepStatus */
/** @typedef {{ step: "clone"|"parse"|"chunk"|"index", status: StepStatus, error?: string, project?: Project }} IngestEvent */
/** @typedef {{ id: string, name: string, repo_url: string, status: "ingesting"|"ready"|"failed", error_message?: string|null, created_at: string, last_opened_at: string, owner_type?: "user"|"guest" }} Project */
/** @typedef {{ name: string, path: string, type: "file"|"dir", children?: TreeNode[] }} TreeNode */
/** @typedef {{ path: string, startLine: number, endLine: number }} Citation */
/** @typedef {{ path: string, functionName: string, startLine: number, endLine: number }} RetrievedChunk */
/** @typedef {{ answer: string, citations: Citation[], retrievedChunks: RetrievedChunk[] }} ChatResult */
/** @typedef {{ line: number, severity: "error"|"warning"|"style", message: string }} Issue */
/** @typedef {{ approved: boolean, issues: Issue[], fixedCode: string, explanation: string, iterations: number, retrievedChunks: RetrievedChunk[] }} ReviewResult */
/** @typedef {{ attempt: number, maxAttempts: number, stage: "Retriever"|"Reviewer"|"Coder", status: StepStatus }} ReviewEvent */

export const INGEST_STEPS = [
  { id: "clone", label: "Cloning" },
  { id: "parse", label: "Parsing files" },
  { id: "chunk", label: "Chunking (AST)" },
  { id: "index", label: "Building vector index" },
];

export function isValidRepoUrl(url) {
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(\.git)?\/?$/.test(url.trim());
}

export function deriveRepoName(url) {
  const cleaned = url.trim().replace(/\/$/, "").replace(/\.git$/, "");
  const parts = cleaned.split("/");
  return parts[parts.length - 1] || "repository";
}

async function getAuthHeaders() {
  const headers = {};
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
      return headers;
    }
  }
  headers["X-Guest-Session"] = getGuestSessionId();
  return headers;
}

async function parseErrorMessage(res, fallback) {
  try {
    const data = await res.json();
    if (typeof data?.detail === "string") return data.detail;
    if (typeof data?.error === "string") return data.error;
  } catch {
    try {
      const text = await res.text();
      if (text) return text;
    } catch {
      // ignore
    }
  }
  return fallback;
}

// ---------------- Mock store ----------------

const MOCK_PROJECTS_KEY = "repo_agent_mock_projects";

const AUTH_BUGGY = `"""Authentication helpers for the Flask app."""
import hashlib
from app.models import User
from app.db import session


def hash_password(password):
    return hashlib.md5(password.encode()).hexdigest()


def verify_password(user, password):
    return user.password_hash == hash_password(password)


def authenticate(username, password):
    user = session.query(User).filter(User.username == username).first()
    if verify_password(user, password):
        return user
    return None


def login_required(view):
    def wrapper(*args, **kwargs):
        from flask import g, abort
        if g.user == None:
            abort(401)
        return view(*args, **kwargs)
    return wrapper
`;

const AUTH_FIXED = `"""Authentication helpers for the Flask app."""
import functools
from werkzeug.security import generate_password_hash, check_password_hash
from app.models import User
from app.db import session


def hash_password(password):
    return generate_password_hash(password)


def verify_password(user, password):
    if user is None:
        return False
    return check_password_hash(user.password_hash, password)


def authenticate(username, password):
    user = session.query(User).filter(User.username == username).first()
    if verify_password(user, password):
        return user
    return None


def login_required(view):
    @functools.wraps(view)
    def wrapper(*args, **kwargs):
        from flask import g, abort
        if g.user is None:
            abort(401)
        return view(*args, **kwargs)
    return wrapper
`;

const FILES = {
  "README.md": "# flask-tasks\n\nA small task tracker API built with Flask and SQLAlchemy.\n\n## Run\n\n```bash\npip install -r requirements.txt\npython run.py\n```\n",
  "requirements.txt": "flask==3.0.0\nsqlalchemy==2.0.23\nwerkzeug==3.0.1\npytest==7.4.3\n",
  "run.py": 'from app import create_app\n\napp = create_app()\n\nif __name__ == "__main__":\n    app.run(debug=True)\n',
  "config.py": 'import os\n\n\nclass Config:\n    SECRET_KEY = os.environ.get("SECRET_KEY", "dev")\n    DATABASE_URL = os.environ.get("DATABASE_URL", "sqlite:///tasks.db")\n    PAGE_SIZE = 20\n',
  "app/__init__.py": 'from flask import Flask\nfrom config import Config\n\n\ndef create_app():\n    app = Flask(__name__)\n    app.config.from_object(Config)\n\n    from app.routes.tasks import bp as tasks_bp\n    from app.routes.users import bp as users_bp\n    app.register_blueprint(tasks_bp)\n    app.register_blueprint(users_bp)\n\n    from app.middleware import load_user\n    app.before_request(load_user)\n    return app\n',
  "app/auth.py": AUTH_BUGGY,
  "app/db.py": 'from sqlalchemy import create_engine\nfrom sqlalchemy.orm import sessionmaker\nfrom config import Config\n\nengine = create_engine(Config.DATABASE_URL)\nSession = sessionmaker(bind=engine)\nsession = Session()\n',
  "app/models.py": 'from sqlalchemy import Column, Integer, String, Boolean, ForeignKey\nfrom sqlalchemy.orm import declarative_base, relationship\n\nBase = declarative_base()\n\n\nclass User(Base):\n    __tablename__ = "users"\n    id = Column(Integer, primary_key=True)\n    username = Column(String(80), unique=True, nullable=False)\n    password_hash = Column(String(256), nullable=False)\n    tasks = relationship("Task", back_populates="owner")\n\n\nclass Task(Base):\n    __tablename__ = "tasks"\n    id = Column(Integer, primary_key=True)\n    title = Column(String(200), nullable=False)\n    done = Column(Boolean, default=False)\n    owner_id = Column(Integer, ForeignKey("users.id"))\n    owner = relationship("User", back_populates="tasks")\n',
  "app/middleware.py": 'from flask import g, session as flask_session\nfrom app.db import session\nfrom app.models import User\n\n\ndef load_user():\n    user_id = flask_session.get("user_id")\n    g.user = session.get(User, user_id) if user_id else None\n',
  "app/routes/__init__.py": "",
  "app/routes/tasks.py": 'from flask import Blueprint, jsonify, request, g\nfrom app.auth import login_required\nfrom app.services.task_service import list_tasks, create_task\n\nbp = Blueprint("tasks", __name__, url_prefix="/tasks")\n\n\n@bp.get("/")\n@login_required\ndef index():\n    page = int(request.args.get("page", 1))\n    return jsonify(list_tasks(g.user, page))\n\n\n@bp.post("/")\n@login_required\ndef create():\n    data = request.get_json()\n    return jsonify(create_task(g.user, data["title"])), 201\n',
  "app/routes/users.py": 'from flask import Blueprint, jsonify, request, session as flask_session\nfrom app.auth import authenticate\n\nbp = Blueprint("users", __name__, url_prefix="/users")\n\n\n@bp.post("/login")\ndef login():\n    data = request.get_json()\n    user = authenticate(data["username"], data["password"])\n    if not user:\n        return jsonify({"error": "invalid credentials"}), 401\n    flask_session["user_id"] = user.id\n    return jsonify({"id": user.id, "username": user.username})\n',
  "app/services/__init__.py": "",
  "app/services/task_service.py": 'from app.db import session\nfrom app.models import Task\nfrom config import Config\n\n\ndef list_tasks(user, page=1):\n    q = session.query(Task).filter(Task.owner_id == user.id)\n    items = q.offset((page - 1) * Config.PAGE_SIZE).limit(Config.PAGE_SIZE).all()\n    return [{"id": t.id, "title": t.title, "done": t.done} for t in items]\n\n\ndef create_task(user, title):\n    task = Task(title=title, owner_id=user.id)\n    session.add(task)\n    session.commit()\n    return {"id": task.id, "title": task.title, "done": task.done}\n',
  "tests/test_auth.py": 'from app.auth import hash_password\n\n\ndef test_hash_is_not_plaintext():\n    assert hash_password("secret") != "secret"\n',
  "tests/test_tasks.py": 'def test_list_tasks_requires_login(client):\n    res = client.get("/tasks/")\n    assert res.status_code == 401\n',
};

function buildTree(paths) {
  const root = { name: "", path: "", type: "dir", children: [] };
  for (const p of paths) {
    const parts = p.split("/");
    let node = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      let child = node.children.find((c) => c.name === part);
      if (!child) {
        child = i === parts.length - 1 ? { name: part, path, type: "file" } : { name: part, path, type: "dir", children: [] };
        node.children.push(child);
      }
      node = child;
    });
  }
  const sort = (n) => {
    if (!n.children) return;
    n.children.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

const MOCK_ANSWERS = [
  {
    match: /auth|login|password/i,
    answer:
      "Authentication is session-based:\n\n1. `POST /users/login` calls `authenticate()` which looks up the user and checks the password with `verify_password()`.\n2. On success the user id is stored in the Flask session.\n3. `load_user()` runs before every request and sets `g.user`.\n4. Routes are protected with the `@login_required` decorator.\n\n```python\n@bp.get(\"/\")\n@login_required\ndef index():\n    ...\n```\n\n> Note: passwords are hashed with **MD5**, which is not safe for production.",
    citations: [
      { path: "app/auth.py", startLine: 7, endLine: 19 },
      { path: "app/routes/users.py", startLine: 7, endLine: 14 },
      { path: "app/middleware.py", startLine: 6, endLine: 8 },
    ],
    retrievedChunks: [
      { path: "app/auth.py", functionName: "authenticate", startLine: 15, endLine: 19 },
      { path: "app/auth.py", functionName: "login_required", startLine: 22, endLine: 28 },
      { path: "app/routes/users.py", functionName: "login", startLine: 7, endLine: 14 },
      { path: "app/middleware.py", functionName: "load_user", startLine: 6, endLine: 8 },
    ],
  },
  {
    match: /task|paginat|page/i,
    answer:
      "Tasks are served by the `tasks` blueprint. `GET /tasks/` reads a `page` query param and delegates to `list_tasks()`, which filters by the current user and uses `offset/limit` with `Config.PAGE_SIZE` (20).",
    citations: [
      { path: "app/routes/tasks.py", startLine: 8, endLine: 12 },
      { path: "app/services/task_service.py", startLine: 6, endLine: 9 },
    ],
    retrievedChunks: [
      { path: "app/routes/tasks.py", functionName: "index", startLine: 8, endLine: 12 },
      { path: "app/services/task_service.py", functionName: "list_tasks", startLine: 6, endLine: 9 },
    ],
  },
  {
    match: /.*/,
    answer:
      "This is a small **Flask + SQLAlchemy** task tracker. `create_app()` wires up config, registers the `tasks` and `users` blueprints and installs a `before_request` hook that loads the current user. Data models live in `app/models.py`.",
    citations: [
      { path: "app/__init__.py", startLine: 5, endLine: 15 },
      { path: "app/models.py", startLine: 7, endLine: 22 },
    ],
    retrievedChunks: [
      { path: "app/__init__.py", functionName: "create_app", startLine: 5, endLine: 15 },
      { path: "app/models.py", functionName: "User", startLine: 7, endLine: 12 },
      { path: "app/models.py", functionName: "Task", startLine: 15, endLine: 22 },
    ],
  },
];

let memoryMockProjects = [];

function readMockProjects() {
  if (typeof window === "undefined") return memoryMockProjects;
  try {
    const raw = window.sessionStorage.getItem(MOCK_PROJECTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return memoryMockProjects;
  }
}

function writeMockProjects(projects) {
  memoryMockProjects = projects;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(MOCK_PROJECTS_KEY, JSON.stringify(projects));
  } catch {
    // ignore storage failures
  }
}

// ---------------- Public API ----------------

/** @returns {Promise<Project[]>} */
export async function listProjects() {
  if (!USE_MOCK) {
    const headers = await getAuthHeaders();
    const res = await fetch(`${API_URL}/api/projects`, { headers });
    if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to load projects"));
    return res.json();
  }
  await wait(150);
  const items = readMockProjects();
  return [...items].sort((a, b) => new Date(b.last_opened_at).getTime() - new Date(a.last_opened_at).getTime());
}

/**
 * Create and ingest a repository project. Streams NDJSON step events.
 * @param {{ repo_url: string, name?: string }} payload
 * @param {(e: IngestEvent) => void} [onEvent]
 * @returns {Promise<Project>}
 */
export async function createProject(payload, onEvent = () => {}) {
  const repo_url = (payload?.repo_url || "").trim();
  const name = (payload?.name || "").trim() || deriveRepoName(repo_url);
  if (!isValidRepoUrl(repo_url)) {
    throw new Error("Invalid GitHub URL. Use https://github.com/owner/repo");
  }

  if (!USE_MOCK) {
    const headers = {
      ...(await getAuthHeaders()),
      "Content-Type": "application/json",
    };
    const res = await fetch(`${API_URL}/api/projects`, {
      method: "POST",
      headers,
      body: JSON.stringify({ repo_url, name }),
    });
    if (!res.ok || !res.body) {
      throw new Error(await parseErrorMessage(res, "Project creation failed"));
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let createdProject = null;

    const handleLine = (line) => {
      if (!line.trim()) return;
      const evt = JSON.parse(line);
      if (evt.project) createdProject = evt.project;
      if (evt.step) onEvent(evt);
      if (evt.status === "failed") {
        throw new Error(evt.error || `${evt.step || "ingest"} failed`);
      }
    };

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const l of lines) handleLine(l);
    }
    if (buf.trim()) handleLine(buf);

    if (!createdProject) {
      throw new Error("Server completed without returning project metadata");
    }
    return createdProject;
  }

  const now = new Date().toISOString();
  const project = {
    id: `mock-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    repo_url,
    status: "ingesting",
    error_message: null,
    created_at: now,
    last_opened_at: now,
    owner_type: "guest",
  };

  for (const s of INGEST_STEPS) {
    onEvent({ step: s.id, status: "running" });
    await wait(450);
    if (s.id === "clone" && /fail|private/i.test(repo_url)) {
      onEvent({ step: s.id, status: "failed", error: "Repository not found or private" });
      throw new Error("Clone failed: repository not found or private");
    }
    onEvent({ step: s.id, status: "done" });
  }

  const readyProject = { ...project, status: "ready", last_opened_at: new Date().toISOString() };
  const existing = readMockProjects();
  writeMockProjects([readyProject, ...existing]);
  return readyProject;
}

/** @param {string} projectId @returns {Promise<Project>} */
export async function getProject(projectId) {
  if (!USE_MOCK) {
    const headers = await getAuthHeaders();
    const res = await fetch(`${API_URL}/api/projects/${encodeURIComponent(projectId)}`, { headers });
    if (!res.ok) throw new Error(await parseErrorMessage(res, "Project not found"));
    return res.json();
  }
  await wait(80);
  const items = readMockProjects();
  const found = items.find((p) => p.id === projectId);
  if (!found) throw new Error("Project not found");
  const updated = { ...found, last_opened_at: new Date().toISOString() };
  writeMockProjects(items.map((p) => (p.id === projectId ? updated : p)));
  return updated;
}

/** @param {string} projectId @returns {Promise<void>} */
export async function deleteProject(projectId) {
  if (!USE_MOCK) {
    const headers = await getAuthHeaders();
    const res = await fetch(`${API_URL}/api/projects/${encodeURIComponent(projectId)}`, {
      method: "DELETE",
      headers,
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to delete project"));
    return;
  }
  await wait(80);
  writeMockProjects(readMockProjects().filter((p) => p.id !== projectId));
}

/** @param {string} projectId @returns {Promise<TreeNode[]>} */
export async function getTree(projectId) {
  if (!USE_MOCK) {
    const headers = await getAuthHeaders();
    const res = await fetch(`${API_URL}/api/projects/${encodeURIComponent(projectId)}/tree`, { headers });
    if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to load file tree"));
    return res.json();
  }
  await wait(250);
  return buildTree(Object.keys(FILES));
}

/** @param {string} projectId @param {string} path @returns {Promise<string>} */
export async function getFile(projectId, path) {
  if (!USE_MOCK) {
    const headers = await getAuthHeaders();
    const res = await fetch(
      `${API_URL}/api/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(path)}`,
      { headers },
    );
    if (!res.ok) throw new Error(await parseErrorMessage(res, `File not found: ${path}`));
    return res.text();
  }
  await wait(100);
  if (!(path in FILES)) throw new Error(`File not found: ${path}`);
  return FILES[path];
}

/** @param {string} projectId @param {string} question @returns {Promise<ChatResult>} */
export async function chat(projectId, question) {
  if (!USE_MOCK) {
    const headers = {
      ...(await getAuthHeaders()),
      "Content-Type": "application/json",
    };
    const res = await fetch(`${API_URL}/api/projects/${encodeURIComponent(projectId)}/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ question }),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res, "Chat failed"));
    return res.json();
  }
  await wait(900);
  const hit = MOCK_ANSWERS.find((a) => a.match.test(question));
  return { answer: hit.answer, citations: hit.citations, retrievedChunks: hit.retrievedChunks };
}

/**
 * Review a file. onEvent receives agent timeline updates.
 * @param {string} projectId
 * @param {string} path
 * @param {string} code
 * @param {(e: ReviewEvent) => void} [onEvent]
 * @returns {Promise<ReviewResult>}
 */
export async function reviewCode(projectId, path, code, onEvent = () => {}) {
  if (!USE_MOCK) {
    onEvent({ attempt: 1, maxAttempts: 3, stage: "Retriever", status: "running" });
    const headers = {
      ...(await getAuthHeaders()),
      "Content-Type": "application/json",
    };
    const res = await fetch(`${API_URL}/api/projects/${encodeURIComponent(projectId)}/review`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path, code }),
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res, "Review failed"));
    const data = await res.json();
    onEvent({ attempt: data.iterations || 1, maxAttempts: 3, stage: "Reviewer", status: "done" });
    return data;
  }
  const maxAttempts = 3;
  const clean = path !== "app/auth.py" || code.includes("check_password_hash");
  const iterations = clean ? 1 : 2;
  for (let attempt = 1; attempt <= iterations; attempt++) {
    const stages = clean ? ["Retriever", "Reviewer"] : ["Retriever", "Reviewer", "Coder"];
    for (const stage of stages) {
      onEvent({ attempt, maxAttempts, stage, status: "running" });
      await wait(500);
      onEvent({ attempt, maxAttempts, stage, status: "done" });
    }
  }
  const retrievedChunks = [
    { path, functionName: "<module>", startLine: 1, endLine: code.split("\n").length },
    { path: "app/models.py", functionName: "User", startLine: 7, endLine: 12 },
  ];
  if (clean) return { approved: true, issues: [], fixedCode: code, explanation: "The Reviewer approved this file.", iterations, retrievedChunks };
  return {
    approved: false,
    iterations,
    retrievedChunks,
    explanation: "Found security and correctness problems in password handling.",
    fixedCode: AUTH_FIXED,
    issues: [
      { line: 8, severity: "error", message: "MD5 is not a safe password hash. Use werkzeug's generate_password_hash." },
      { line: 12, severity: "error", message: "verify_password crashes with AttributeError when user is None." },
      { line: 23, severity: "warning", message: "Decorator wrapper does not use functools.wraps, breaking Flask endpoint names." },
      { line: 25, severity: "style", message: "Use `is None` instead of `== None`." },
    ],
  };
}
