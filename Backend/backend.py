import asyncio
import json
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import Depends, FastAPI, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse, StreamingResponse
from pydantic import BaseModel, Field

import supabase_store as store
from pipeline import ingest_repository, run_chat, run_review, validate_repo_url
from supabase_store import OwnerContext, get_owner_context, settings


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    store.cleanup_expired_guests()
    yield


app = FastAPI(title="Repo Agent API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class CreateProjectRequest(BaseModel):
    repo_url: str = Field(..., min_length=1)
    name: Optional[str] = None


class ChatRequest(BaseModel):
    question: str = Field(..., min_length=1)


class ReviewRequest(BaseModel):
    path: str = Field(..., min_length=1)
    code: str


async def _get_owned_project(owner: OwnerContext, project_id: str, touch_last_opened: bool = False) -> dict[str, Any]:
    store.validate_project_id(project_id)
    if owner.owner_type == "user":
        return await store.get_user_project(owner, project_id, touch_last_opened=touch_last_opened)
    return store.get_guest_project(owner, project_id, touch_last_opened=touch_last_opened)


@app.get("/api/health")
async def health():
    return {
        "status": "ok",
        "supabaseConfigured": settings.is_supabase_configured,
        "llmProvider": settings.active_llm_provider,
    }


@app.get("/api/projects")
async def list_projects(owner: OwnerContext = Depends(get_owner_context)):
    if owner.owner_type == "user":
        return await store.list_user_projects(owner)
    return store.list_guest_projects(owner)


@app.post("/api/projects")
async def create_project(req: CreateProjectRequest, owner: OwnerContext = Depends(get_owner_context)):
    try:
        normalized_url, derived_name = validate_repo_url(req.repo_url)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    project_id = str(uuid.uuid4())
    project_name = (req.name or "").strip() or derived_name
    now = datetime.now(timezone.utc).isoformat()

    if owner.owner_type == "user":
        project = await store.create_user_project(owner=owner, project_id=project_id, name=project_name, repo_url=normalized_url)
    else:
        project = store.save_guest_project(
            owner,
            {
                "id": project_id,
                "name": project_name,
                "repo_url": normalized_url,
                "status": "ingesting",
                "error_message": None,
                "created_at": now,
                "last_opened_at": now,
                "owner_type": "guest",
            },
        )

    target_repo = store.repo_dir(owner, project_id)
    target_vs = store.vectorstore_dir(owner, project_id)

    async def stream_events():
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        last_step = "clone"

        def emit(step: str, step_status: str, error: Optional[str] = None) -> None:
            nonlocal last_step
            last_step = step
            payload: dict[str, Any] = {"step": step, "status": step_status}
            if error:
                payload["error"] = error
            loop.call_soon_threadsafe(queue.put_nowait, payload)

        async def worker() -> None:
            nonlocal project
            try:
                await asyncio.to_thread(ingest_repository, normalized_url, target_repo, target_vs, emit)
                ready_ts = datetime.now(timezone.utc).isoformat()
                if owner.owner_type == "user":
                    project = await store.update_user_project(owner, project_id, {"status": "ready", "error_message": None, "last_opened_at": ready_ts})
                else:
                    project = store.save_guest_project(owner, {**project, "status": "ready", "error_message": None, "last_opened_at": ready_ts})
                await queue.put({"project": project})
            except Exception as exc:
                err_msg = str(exc)
                if owner.owner_type == "user":
                    store.delete_project_files(owner, project_id)
                    try:
                        await store.update_user_project(owner, project_id, {"status": "failed", "error_message": err_msg})
                    except Exception:
                        pass
                else:
                    store.save_guest_project(owner, {**project, "status": "failed", "error_message": err_msg})
                await queue.put({"step": last_step, "status": "failed", "error": err_msg})
            finally:
                await queue.put(None)

        task = asyncio.create_task(worker())
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                yield json.dumps(item) + "\n"
        finally:
            if not task.done():
                await task

    return StreamingResponse(stream_events(), media_type="application/x-ndjson")


@app.get("/api/projects/{project_id}")
async def get_project(project_id: str, owner: OwnerContext = Depends(get_owner_context)):
    return await _get_owned_project(owner, project_id, touch_last_opened=True)


@app.delete("/api/projects/{project_id}")
async def delete_project(project_id: str, owner: OwnerContext = Depends(get_owner_context)):
    store.validate_project_id(project_id)
    if owner.owner_type == "user":
        await store.delete_user_project(owner, project_id)
    else:
        store.get_guest_project(owner, project_id, touch_last_opened=False)
    store.delete_project_files(owner, project_id)
    return {"status": "deleted", "id": project_id}


@app.get("/api/projects/{project_id}/tree")
async def get_project_tree(project_id: str, owner: OwnerContext = Depends(get_owner_context)):
    project = await _get_owned_project(owner, project_id)
    if project.get("status") != "ready":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Project is not ready ({project.get('status')})")
    return store.build_file_tree(store.repo_dir(owner, project_id))


@app.get("/api/projects/{project_id}/file", response_class=PlainTextResponse)
async def get_project_file(project_id: str, path: str = Query(..., min_length=1), owner: OwnerContext = Depends(get_owner_context)):
    project = await _get_owned_project(owner, project_id)
    if project.get("status") != "ready":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Project is not ready ({project.get('status')})")
    target = store.safe_resolve_file(store.repo_dir(owner, project_id), path)
    return PlainTextResponse(target.read_text(encoding="utf-8", errors="replace"))


@app.post("/api/projects/{project_id}/chat")
async def chat_with_project(project_id: str, req: ChatRequest, owner: OwnerContext = Depends(get_owner_context)):
    project = await _get_owned_project(owner, project_id)
    if project.get("status") != "ready":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Project is not ready ({project.get('status')})")
    return await asyncio.to_thread(run_chat, store.repo_dir(owner, project_id), store.vectorstore_dir(owner, project_id), req.question)


@app.post("/api/projects/{project_id}/review")
async def review_project_file(project_id: str, req: ReviewRequest, owner: OwnerContext = Depends(get_owner_context)):
    project = await _get_owned_project(owner, project_id)
    if project.get("status") != "ready":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Project is not ready ({project.get('status')})")
    return await asyncio.to_thread(run_review, store.repo_dir(owner, project_id), store.vectorstore_dir(owner, project_id), req.path, req.code)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend:app", host="127.0.0.1", port=8000, reload=True)
