import json
import os
import re
import shutil
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional

import httpx
import jwt
from dotenv import load_dotenv
from fastapi import HTTPException, Request, status
from jwt import PyJWKClient

BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(BACKEND_DIR / ".env")


class Settings:
    def __init__(self) -> None:
        raw_sb_url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
        if raw_sb_url.endswith("/rest/v1"):
            raw_sb_url = raw_sb_url[: -len("/rest/v1")].rstrip("/")
        self.supabase_url: str = raw_sb_url
        self.supabase_anon_key: str = os.getenv("SUPABASE_ANON_KEY", "").strip()
        self.supabase_service_role_key: str = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
        self.supabase_jwt_secret: str = os.getenv("SUPABASE_JWT_SECRET", "").strip()

        self.groq_api_key: str = os.getenv("GROQ_API_KEY", "").strip()
        self.gemini_api_key: str = (
            os.getenv("GEMINI_API_KEY", "").strip() or os.getenv("GOOGLE_API_KEY", "").strip()
        )
        self.openai_api_key: str = os.getenv("OPENAI_API_KEY", "").strip()
        self.llm_provider: str = os.getenv("LLM_PROVIDER", "auto").strip().lower()

        self.groq_model: str = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b").strip()
        self.gemini_model: str = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip()
        self.gemini_embedding_model: str = os.getenv("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001").strip()
        self.openai_model: str = os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip()
        self.openai_embedding_model: str = os.getenv("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small").strip()

        raw_data_dir = os.getenv("DATA_DIR", "./data").strip()
        data_path = Path(raw_data_dir)
        self.data_dir: Path = (data_path if data_path.is_absolute() else (BACKEND_DIR / data_path)).resolve()

        raw_origins = os.getenv(
            "ALLOWED_ORIGINS",
            "http://localhost:3000,http://localhost:5173,http://127.0.0.1:3000,http://127.0.0.1:5173",
        )
        self.allowed_origins: list[str] = [o.strip() for o in raw_origins.split(",") if o.strip()]
        self.guest_ttl_hours: int = int(os.getenv("GUEST_TTL_HOURS", "24"))

    @property
    def is_supabase_configured(self) -> bool:
        return bool(self.supabase_url and (self.supabase_service_role_key or self.supabase_anon_key))

    @property
    def active_llm_provider(self) -> str | None:
        if self.llm_provider == "groq" and self.groq_api_key:
            return "groq"
        if self.llm_provider == "gemini" and self.gemini_api_key:
            return "gemini"
        if self.llm_provider == "openai" and self.openai_api_key:
            return "openai"
        if self.groq_api_key:
            return "groq"
        if self.gemini_api_key:
            return "gemini"
        if self.openai_api_key:
            return "openai"
        return None


settings = Settings()

# ---------------- Auth (Supabase JWT + Guest Session) ----------------

SAFE_ID_RE = re.compile(r"^[0-9a-fA-F-]{8,64}$")
_jwks_client: Optional[PyJWKClient] = None


def _get_jwks_client() -> Optional[PyJWKClient]:
    global _jwks_client
    if not settings.supabase_url:
        return None
    if _jwks_client is None:
        _jwks_client = PyJWKClient(f"{settings.supabase_url}/auth/v1/.well-known/jwks.json", cache_keys=True)
    return _jwks_client


@dataclass(frozen=True)
class OwnerContext:
    owner_type: Literal["user", "guest"]
    owner_id: str
    email: Optional[str] = None
    access_token: Optional[str] = None


async def _verify_supabase_token(token: str) -> dict:
    try:
        header = jwt.get_unverified_header(token)
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Malformed authentication token") from exc

    alg = (header.get("alg") or "").upper()

    if alg.startswith("HS") and settings.supabase_jwt_secret:
        try:
            return jwt.decode(token, settings.supabase_jwt_secret, algorithms=["HS256"], options={"verify_aud": False})
        except jwt.PyJWTError as exc:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired Supabase token") from exc

    jwks_client = _get_jwks_client()
    if jwks_client is not None and alg in {"ES256", "RS256", "EDDSA"}:
        try:
            signing_key = jwks_client.get_signing_key_from_jwt(token)
            return jwt.decode(token, signing_key.key, algorithms=["ES256", "RS256", "EdDSA"], options={"verify_aud": False})
        except Exception:
            pass

    api_key = settings.supabase_anon_key or settings.supabase_service_role_key
    if not settings.supabase_url or not api_key:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Supabase auth is not configured")

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(
            f"{settings.supabase_url}/auth/v1/user",
            headers={"apikey": api_key, "Authorization": f"Bearer {token}"},
        )
    if resp.status_code != 200:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired Supabase session")
    user_data = resp.json()
    return {"sub": user_data.get("id"), "email": user_data.get("email")}


async def get_owner_context(request: Request) -> OwnerContext:
    auth_header = request.headers.get("authorization", "").strip()
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
        if not token:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Empty Bearer token")
        claims = await _verify_supabase_token(token)
        user_id = claims.get("sub")
        if not user_id or not SAFE_ID_RE.match(str(user_id)):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid user claim in token")
        return OwnerContext(owner_type="user", owner_id=str(user_id), email=claims.get("email"), access_token=token)

    guest_id = request.headers.get("x-guest-session", "").strip()
    if guest_id:
        if not SAFE_ID_RE.match(guest_id):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid X-Guest-Session identifier")
        return OwnerContext(owner_type="guest", owner_id=guest_id)

    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Provide Authorization: Bearer <token> or X-Guest-Session")


# ---------------- Supabase Postgres REST CRUD ----------------


def _rest_headers(owner: OwnerContext, prefer: Optional[str] = None) -> dict[str, str]:
    if not settings.supabase_url:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="SUPABASE_URL is not configured")
    if settings.supabase_service_role_key:
        key = settings.supabase_service_role_key
        headers = {"apikey": key, "Content-Type": "application/json"}
        if not key.startswith("sb_"):
            headers["Authorization"] = f"Bearer {key}"
    elif settings.supabase_anon_key and owner.access_token:
        headers = {
            "apikey": settings.supabase_anon_key,
            "Authorization": f"Bearer {owner.access_token}",
            "Content-Type": "application/json",
        }
    else:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Supabase credentials not configured")
    if prefer:
        headers["Prefer"] = prefer
    return headers


def _projects_url() -> str:
    return f"{settings.supabase_url}/rest/v1/projects"


async def list_user_projects(owner: OwnerContext) -> list[dict[str, Any]]:
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            _projects_url(),
            headers=_rest_headers(owner),
            params={"user_id": f"eq.{owner.owner_id}", "order": "last_opened_at.desc", "select": "*"},
        )
    if resp.status_code >= 400:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Supabase error: {resp.text}")
    rows = resp.json()
    for row in rows:
        row["owner_type"] = "user"
    return rows


async def create_user_project(owner: OwnerContext, project_id: str, name: str, repo_url: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post(
            _projects_url(),
            headers=_rest_headers(owner, prefer="return=representation"),
            json={"id": project_id, "user_id": owner.owner_id, "name": name, "repo_url": repo_url, "status": "ingesting"},
        )
    if resp.status_code >= 400:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Supabase error: {resp.text}")
    rows = resp.json()
    row = rows[0] if isinstance(rows, list) else rows
    row["owner_type"] = "user"
    return row


async def update_user_project(owner: OwnerContext, project_id: str, updates: dict[str, Any]) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.patch(
            _projects_url(),
            headers=_rest_headers(owner, prefer="return=representation"),
            params={"id": f"eq.{project_id}", "user_id": f"eq.{owner.owner_id}"},
            json=updates,
        )
    if resp.status_code >= 400:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Supabase error: {resp.text}")
    rows = resp.json()
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    row = rows[0]
    row["owner_type"] = "user"
    return row


async def get_user_project(owner: OwnerContext, project_id: str, touch_last_opened: bool = False) -> dict[str, Any]:
    if touch_last_opened:
        return await update_user_project(owner, project_id, {"last_opened_at": datetime.now(timezone.utc).isoformat()})
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            _projects_url(),
            headers=_rest_headers(owner),
            params={"id": f"eq.{project_id}", "user_id": f"eq.{owner.owner_id}", "select": "*"},
        )
    if resp.status_code >= 400:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Supabase error: {resp.text}")
    rows = resp.json()
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    row = rows[0]
    row["owner_type"] = "user"
    return row


async def delete_user_project(owner: OwnerContext, project_id: str) -> None:
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.delete(
            _projects_url(),
            headers=_rest_headers(owner, prefer="return=representation"),
            params={"id": f"eq.{project_id}", "user_id": f"eq.{owner.owner_id}"},
        )
    if resp.status_code >= 400:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Supabase error: {resp.text}")
    if not resp.json():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")


# ---------------- Per-User / Per-Guest Disk Storage ----------------

IGNORED_DIRS = {
    ".git", "node_modules", "__pycache__", ".venv", "venv", "env",
    ".mypy_cache", ".pytest_cache", ".ruff_cache", "dist", "build",
    ".next", ".tanstack", ".output", "coverage",
}


def validate_project_id(project_id: str) -> str:
    if not SAFE_ID_RE.match(project_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid project identifier")
    return project_id


def project_root(owner: OwnerContext, project_id: str) -> Path:
    validate_project_id(project_id)
    bucket = "users" if owner.owner_type == "user" else "guests"
    base = (settings.data_dir / bucket / owner.owner_id / "projects").resolve()
    root = (base / project_id).resolve()
    if not str(root).startswith(str(base)):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid project path")
    return root


def repo_dir(owner: OwnerContext, project_id: str) -> Path:
    return project_root(owner, project_id) / "repo"


def vectorstore_dir(owner: OwnerContext, project_id: str) -> Path:
    return project_root(owner, project_id) / "vectorstore"


def save_guest_project(owner: OwnerContext, project: dict[str, Any]) -> dict[str, Any]:
    root = project_root(owner, project["id"])
    root.mkdir(parents=True, exist_ok=True)
    (root / "meta.json").write_text(json.dumps(project, indent=2), encoding="utf-8")
    return project


def get_guest_project(owner: OwnerContext, project_id: str, touch_last_opened: bool = False) -> dict[str, Any]:
    meta_path = project_root(owner, project_id) / "meta.json"
    if not meta_path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    data = json.loads(meta_path.read_text(encoding="utf-8"))
    if touch_last_opened:
        data["last_opened_at"] = datetime.now(timezone.utc).isoformat()
        meta_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return data


def list_guest_projects(owner: OwnerContext) -> list[dict[str, Any]]:
    projects_dir = settings.data_dir / "guests" / owner.owner_id / "projects"
    if not projects_dir.is_dir():
        return []
    items: list[dict[str, Any]] = []
    for entry in projects_dir.iterdir():
        meta = entry / "meta.json"
        if meta.is_file():
            try:
                items.append(json.loads(meta.read_text(encoding="utf-8")))
            except Exception:
                continue
    items.sort(key=lambda x: x.get("last_opened_at", ""), reverse=True)
    return items


def delete_project_files(owner: OwnerContext, project_id: str) -> None:
    root = project_root(owner, project_id)
    if root.exists():
        shutil.rmtree(root, ignore_errors=True)


def cleanup_expired_guests(ttl_hours: Optional[int] = None) -> int:
    ttl = ttl_hours if ttl_hours is not None else settings.guest_ttl_hours
    guests_root = settings.data_dir / "guests"
    if not guests_root.is_dir() or ttl <= 0:
        return 0
    cutoff = time.time() - (ttl * 3600)
    removed = 0
    for guest_dir in guests_root.iterdir():
        if guest_dir.is_dir():
            try:
                if guest_dir.stat().st_mtime < cutoff:
                    shutil.rmtree(guest_dir, ignore_errors=True)
                    removed += 1
            except Exception:
                continue
    return removed


def safe_resolve_file(repo_path: Path, rel_path: str) -> Path:
    if not rel_path or rel_path.startswith("/") or "\\" in rel_path:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid file path")
    if any(p in {"", ".", "..", ".git"} for p in Path(rel_path).parts):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid file path")

    base = repo_path.resolve()
    target = (base / rel_path).resolve()
    try:
        target.relative_to(base)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Path traversal is not permitted") from exc

    if not target.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"File not found: {rel_path}")
    return target


def build_file_tree(repo_path: Path) -> list[dict[str, Any]]:
    if not repo_path.is_dir():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Repository files not found")
    base = repo_path.resolve()

    def walk(current: Path) -> list[dict[str, Any]]:
        dirs, files = [], []
        try:
            entries = sorted(current.iterdir(), key=lambda p: p.name.lower())
        except PermissionError:
            return []
        for entry in entries:
            if entry.is_symlink() or entry.name in IGNORED_DIRS:
                continue
            rel = entry.relative_to(base).as_posix()
            if entry.is_dir():
                children = walk(entry)
                if children:
                    dirs.append({"name": entry.name, "path": rel, "type": "dir", "children": children})
            elif entry.is_file():
                files.append({"name": entry.name, "path": rel, "type": "file"})
        return dirs + files

    return walk(base)
