# Product Requirements Document (PRD): Repo Agent Multi-User Expansion

> [!NOTE]
> **Scope & Status**: This PRD defines the architecture and specifications for expanding **Repo Agent** (`RepoReviewer`) into a multi-user, project-based codebase assistant. **No backend files have been modified yet**—this document serves as the blueprint before implementation.

---

## 1. Product Overview & Goals

Expand the existing single-repository prototype into a multi-user application with persistent project workspaces:

1. **ChatGPT-Style Home & History (`/`):** Landing route displaying a `HISTORY` sidebar of the signed-in user's past repository projects and a clean welcome canvas with a **`+ create a project`** flow.
2. **Original 3-Pane IDE Workspace (`/projects/$projectId`):** Clicking any project in History (or creating a new one) opens the existing `TopBar` + `FileExplorer` + `EditorPanel` + `ChatPanel` workspace loaded with that specific repository's files and vector index.
3. **Minimal Persistence Scope (V1):** Persist **only** user accounts, project metadata, cloned repository files, and the FAISS vector database per user/project. **Full chat history is intentionally excluded** in V1—conversations remain in-memory for the active session to avoid unnecessary complexity.

### Target Base Route UI Reference

![Target ChatGPT-style Home Layout](/home/murali/.gemini/antigravity/brain/666c3645-875c-4533-be58-7c04d5d67fed/.user_uploaded/media_1796623027443_8fd58c98.jpg)

---

## 2. User Modes, Authentication & Tenancy

The application supports **two modes** from the `/` Home screen—no forced login wall:

### 2.1 Guest Mode (No Sign-In Required)
- **Access:** Anyone landing on `/` can immediately click **`+ create a project`**, ingest a public GitHub repo, browse files in the IDE, ask questions, and run code reviews.
- **Session-Only Scope:** Frontend generates an ephemeral `guest_session_id` (UUID stored in `sessionStorage` / memory only—cleared when the browser tab/session ends).
- **No Saved History:** Guest projects are **not** written to Supabase `public.projects`. When the user closes the tab or returns in a new session, their guest history is gone. The sidebar prompts: *"Sign in to save your project history"*.

### 2.2 Signed-In Mode (Supabase Auth — Persistent History)
- **Auth Provider:** **Supabase Auth** (Email + Password; optional GitHub OAuth).
- **Session Handling:**
  - Frontend uses `@supabase/supabase-js` with `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
  - Authenticated requests send `Authorization: Bearer <supabase_access_token>` to the FastAPI backend.
- **Persistent History:** Projects created while signed in are saved in Supabase `public.projects` (`user_id = auth.uid()`) and stored persistently on disk so they appear in `HISTORY` every time the user returns.
- **Backend Verification:**
  - If `Authorization: Bearer <token>` is present, backend validates the Supabase JWT and sets `owner_type = "user"`, `owner_id = user_id` (`sub` claim).
  - If no auth token is present, backend reads `X-Guest-Session: <guest_session_id>` and sets `owner_type = "guest"`, `owner_id = guest_session_id`.
  - Every `/api/projects*` endpoint enforces ownership against `owner_type` + `owner_id`.

---

## 3. Data Model & Storage Architecture

### 3.1 Supabase Postgres Schema (`public.projects`)

Stores lightweight project records so the UI can list a user's History and map each project to its local storage path.

| Column | Type | Constraints / Default | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Unique project identifier |
| `user_id` | `uuid` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` | Owner (Supabase Auth user) |
| `name` | `text` | `NOT NULL` | Display name in History (defaults to repo name) |
| `repo_url` | `text` | `NOT NULL` | GitHub repository HTTPS URL |
| `status` | `text` | `NOT NULL DEFAULT 'ingesting'` (`ingesting`, `ready`, `failed`) | Ingestion pipeline state |
| `error_message` | `text` | `NULL` | Failure reason if `status = 'failed'` |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Creation timestamp |
| `last_opened_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Used to sort `HISTORY` most-recent-first |

**Row Level Security (RLS):** Enabled on `public.projects` with policies restricting `SELECT`, `INSERT`, `UPDATE`, and `DELETE` to rows where `auth.uid() = user_id`.

### 3.2 Backend Filesystem Storage (Isolated Per User/Guest & Project)

Replaces the current hardcoded `repositories/langgraph` and `vectorstore` directories:

```text
data/
  users/
    <user_id>/
      projects/
        <project_id>/
          repo/           # Persistent cloned GitHub repository files
          vectorstore/    # Persistent FAISS index.faiss + index.pkl
  guests/
    <guest_session_id>/
      projects/
        <project_id>/
          repo/           # Ephemeral cloned repo for current guest session
          vectorstore/    # Ephemeral FAISS index for current guest session
```

- Deleting a signed-in project removes **both** its `public.projects` row in Supabase and its `data/users/<user_id>/projects/<project_id>/` folder on disk.
- Guest directories under `data/guests/` are temporary (excluded from Supabase and subject to TTL cleanup, e.g., auto-purged after inactivity or via explicit session cleanup).

---

## 4. Functional Requirements

### 4.1 Frontend Routes & Components (`GITHUB_AGENT/Frontend`)

```mermaid
flowchart LR
  Home["/ (Home: History or Guest Welcome)"] -->|Optional Sign In| Login["/login (Supabase Auth)"]
  Login -->|Authenticated| Home
  Home -->|Click '+ create a project' (Guest or Signed-In)| Modal["Create Project Modal + Ingest Progress"]
  Modal -->|Ingest complete| Workspace["/projects/$projectId (3-Pane IDE)"]
  Home -->|Click saved History item (Signed-In)| Workspace
  Workspace -->|Click Back / Projects| Home
```

| Route / Component | Responsibilities |
| :--- | :--- |
| `/` (`src/routes/index.jsx`) | **ChatGPT-style layout (works for both Guests & Signed-In Users)**:<br>• **Left Sidebar (`HISTORY`)**:<br>  - *Signed-in*: Lists persistent projects from Supabase (`last_opened_at DESC`) with dividers, status indicator, delete option, and user email + **Sign Out**.<br>  - *Guest*: Shows a **"Sign in to save history"** banner/button (and any projects created in the current `sessionStorage` tab session only—wiped when the tab/session ends).<br>• **Main Welcome Canvas**: `"Welcome to Repo Agent"` gradient header + icon, `"Dive deeper into codebase by simply creating a project"` prompt, **`+ create a project`** CTA button, and top-right **Sign In** / user badge. |
| `/login` | Optional Supabase Email/Password Sign In & Sign Up view (plus a `"Continue without signing in"` link back to `/`). |
| **Create Project Modal** | Triggered by `+ create a project`. Accepts GitHub URL (`https://github.com/owner/repo`) + optional project name. Streams 4-step progress (`Cloning` → `Parsing files` → `Chunking (AST)` → `Building vector index`), then navigates to `/projects/$projectId`. |
| `/projects/$projectId` | Renders the existing 3-pane `Workspace` (`TopBar`, `FileExplorer`, `EditorPanel`, `ChatPanel`). |
| `TopBar.jsx` | Adds a **"← Projects"** navigation button back to `/`, displays active project name & repo URL, and shows a subtle `"Guest session · not saved"` badge when unauthenticated with a quick **Sign In** link. |
| `AppProvider.jsx` | Accepts `projectId`, loads project metadata and file tree on mount, resets in-memory `tabs`, `activePath`, `messages`, and `diff` when switching projects. |
| `src/lib/api.js` | Sends `Authorization: Bearer <supabase_jwt>` when signed in, or `X-Guest-Session: <uuid>` when in guest mode; retains `VITE_USE_MOCK` support for offline UI development. |

### 4.2 Backend API Contract (Specification for Backend Phase)

All `/api/projects*` routes accept **either** `Authorization: Bearer <supabase_jwt>` (user mode) **or** `X-Guest-Session: <uuid>` (guest mode), and verify ownership before reading/writing.

| Method & Endpoint | Request | Response / Behavior |
| :--- | :--- | :--- |
| `GET /api/projects` | — | *User mode*: Returns projects from Supabase ordered by `last_opened_at DESC`.<br>*Guest mode*: Returns `[]` (or current guest session's temporary projects if queried). |
| `POST /api/projects` | `{ "repo_url": "...", "name": "..." }` | *User mode*: Inserts Supabase row (`status: ingesting`), clones/indexes into `data/users/<user_id>/projects/<project_id>/`, updates row to `ready` or `failed`.<br>*Guest mode*: Generates ephemeral `project_id`, clones/indexes into `data/guests/<guest_session_id>/projects/<project_id>/` (no Supabase write). Streams NDJSON events in both modes. |
| `GET /api/projects/{project_id}` | — | *User mode*: Updates `last_opened_at = now()` in Supabase and returns metadata.<br>*Guest mode*: Returns ephemeral project metadata if present on disk. |
| `DELETE /api/projects/{project_id}` | — | Deletes local `repo/` + `vectorstore/` directory (and Supabase row if user mode). |
| `GET /api/projects/{project_id}/tree` | — | Walks `repo/` (excluding `.git`, `node_modules`, `__pycache__`, etc.) and returns `TreeNode[]`. |
| `GET /api/projects/{project_id}/file` | `?path=relative/file.py` | Validates path stays inside `repo/` (anti-traversal) and returns plain text content. |
| `POST /api/projects/{project_id}/chat` | `{ "question": "..." }` | Runs LangGraph agent (`langgraph_backend.py`) scoped to the project's `repo/` and `vectorstore/`. Returns `{ answer, citations, retrievedChunks }`. |
| `POST /api/projects/{project_id}/review` | `{ "path": "...", "code": "..." }` | Runs Retriever → Reviewer → Coder against the project's `vectorstore/`. Returns `{ approved, issues, fixedCode, explanation, iterations, retrievedChunks }`. |

---

## 5. Required Refactors for the Existing Python Pipeline (Future Phase)

When moving from PRD to backend implementation, the existing modules in `Github-Repositary-Assistant-main` require the following targeted fixes to support multiple users and projects safely:

1. **Eliminate Global Paths:** Replace hardcoded `repositories/langgraph` and `"vectorstore"` in `clone_url.py`, `parse_files.py`, `database.py`, `retriever.py`, `tools/file_utils.py`, `tools/read_file.py`, and `tools/list_files.py` with per-project paths injected via parameters or `contextvars`.
2. **Fix Shared Mutable State:** In `parse_files.py`, `documents = []` is declared at module scope and would leak documents across projects; move it inside `file_parser(repo_dir)`.
3. **Cross-Platform Git Cleanup:** Replace Windows-only `taskkill` calls in `clone_url.py` with OS-safe cleanup (guarded by `os.name == "nt"`).
4. **Frontend Config Cleanup:** Fix `Frontend/tsconfig.json` `include` and `paths` (`Frontend/src/*` → `src/*`) so TypeScript resolves `@/*` cleanly.

---

## 6. Non-Functional Requirements

- **Tenant Isolation:** Users must never access another user's Supabase row, cloned files, or FAISS index (`403`/`404` enforced on every endpoint + path traversal protection on `/file`).
- **Concurrency Safety:** Two users ingesting or querying different projects simultaneously must not overwrite each other's files or vectorstore.
- **Clean Error Recovery:** Failed clones/parses must mark the project `status = 'failed'` with `error_message` and clean up partial files if needed, allowing retry or deletion from History.

---

## 7. Implementation Milestones

| Phase | Deliverable |
| :--- | :--- |
| **Phase 1: Supabase Setup** | User creates Supabase project, configures Auth, creates `public.projects` table + RLS policies, and supplies `.env` keys. |
| **Phase 2: Frontend UI & Routing** | Auth gate (`/login`), ChatGPT-style `/` History + Welcome view, Create Project modal, and `/projects/$projectId` workspace wiring (verifiable in mock mode). |
| **Phase 3: Backend Implementation** | Integrate LangGraph/FAISS pipeline into `GITHUB_AGENT/Backend`, add Supabase JWT verification, per-project storage, and REST/NDJSON endpoints. |
| **Phase 4: End-to-End Verification** | Connect Frontend (`VITE_USE_MOCK=false`) to FastAPI + Supabase and verify multi-user isolation, ingestion, file viewing, Q&A, and deletion. |
