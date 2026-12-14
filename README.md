# Repo Agent

Multi-user AI codebase assistant built with **TanStack Start (React)**, **FastAPI**, **LangGraph**, **FAISS**, **Groq**, and **Supabase**.

## Project Structure

```text
.
├── Backend/
│   ├── backend.py          # FastAPI REST & NDJSON streaming API
│   ├── pipeline.py         # Git clone, Python AST + line chunking, FAISS, LangGraph chat/review
│   ├── supabase_store.py   # Supabase JWT/guest auth, Postgres CRUD, isolated disk storage
│   ├── requirements.txt    # Python dependencies
│   ├── .env.example        # Backend environment template
│   └── tests/              # Backend unit tests
├── Frontend/
│   ├── public/             # Static assets (favicon.svg, robots.txt)
│   ├── src/
│   │   ├── routes/         # /, /login, /projects/$projectId, __root.tsx
│   │   ├── components/
│   │   │   ├── repo/       # Workspace, AppProvider, FileExplorer, EditorPanel, ChatPanel
│   │   │   └── ui/         # Reusable UI primitives
│   │   ├── lib/            # api.js, auth.jsx (Supabase + guest session)
│   │   └── styles.css      # Theme tokens & styling
│   ├── .env.example        # Frontend environment template
│   └── package.json
└── supabase/
    └── schema.sql          # public.projects table + RLS policies
```

## Quick Start (Local)

### 1. Supabase Setup
1. Create a Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in the **SQL Editor**.
2. Under **Authentication → Sign In / Providers → Email**, enable **Email** (turn **Confirm email** off if testing with dummy emails).
3. Under **Authentication → URL Configuration**, add `http://localhost:3000/**` and `http://localhost:5173/**` to **Redirect URLs**.

### 2. Backend
```bash
cd Backend
python3 -m venv myve
./myve/bin/pip install -r requirements.txt
cp .env.example .env   # Fill in SUPABASE_URL, keys, and GROQ_API_KEY
./myve/bin/uvicorn backend:app --host 127.0.0.1 --port 8000 --reload
```

### 3. Frontend
```bash
cd Frontend
npm install
cp .env.example .env   # Fill in VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm run dev
```
