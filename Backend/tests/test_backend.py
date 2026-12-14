import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import backend  # noqa: E402
from supabase_store import settings  # noqa: E402


class BackendApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self._orig_data_dir = settings.data_dir
        settings.data_dir = Path(self.tmp.name)
        self.client = TestClient(backend.app)

    def tearDown(self) -> None:
        settings.data_dir = self._orig_data_dir
        self.tmp.cleanup()

    def test_health(self) -> None:
        res = self.client.get("/api/health")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["status"], "ok")

    def test_cors_preflight_any_localhost_port(self) -> None:
        res = self.client.options(
            "/api/projects",
            headers={
                "Origin": "http://localhost:3001",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "x-guest-session,authorization",
            },
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers.get("access-control-allow-origin"), "http://localhost:3001")

    def test_requires_auth_or_guest_header(self) -> None:
        res = self.client.get("/api/projects")
        self.assertEqual(res.status_code, 401)

    def test_guest_ingest_tree_file_isolation_and_delete(self) -> None:
        guest_a = "11111111-1111-4111-8111-111111111111"
        guest_b = "22222222-2222-4222-8222-222222222222"

        def fake_clone(_url: str, target_dir: Path) -> None:
            target_dir.mkdir(parents=True, exist_ok=True)
            (target_dir / "app.py").write_text(
                "def greet(name):\n    return f'hi {name}'\n",
                encoding="utf-8",
            )
            (target_dir / "README.md").write_text("# Demo\n", encoding="utf-8")

        with patch("pipeline.clone_repository", side_effect=fake_clone):
            res = self.client.post(
                "/api/projects",
                headers={"X-Guest-Session": guest_a},
                json={"repo_url": "https://github.com/octocat/Hello-World", "name": "demo"},
            )
        self.assertEqual(res.status_code, 200)
        events = [json.loads(line) for line in res.text.strip().splitlines() if line.strip()]
        project = next(e["project"] for e in events if "project" in e)
        project_id = project["id"]
        self.assertEqual(project["status"], "ready")

        # Guest A can list, get, read tree, read file
        listed = self.client.get("/api/projects", headers={"X-Guest-Session": guest_a})
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(len(listed.json()), 1)

        tree_res = self.client.get(
            f"/api/projects/{project_id}/tree",
            headers={"X-Guest-Session": guest_a},
        )
        self.assertEqual(tree_res.status_code, 200)
        names = [n["name"] for n in tree_res.json()]
        self.assertIn("app.py", names)

        file_res = self.client.get(
            f"/api/projects/{project_id}/file",
            params={"path": "app.py"},
            headers={"X-Guest-Session": guest_a},
        )
        self.assertEqual(file_res.status_code, 200)
        self.assertIn("def greet", file_res.text)

        # Path traversal must be rejected
        trav_res = self.client.get(
            f"/api/projects/{project_id}/file",
            params={"path": "../../etc/passwd"},
            headers={"X-Guest-Session": guest_a},
        )
        self.assertIn(trav_res.status_code, {400, 403})

        # Guest B must NOT access Guest A's project
        b_get = self.client.get(
            f"/api/projects/{project_id}",
            headers={"X-Guest-Session": guest_b},
        )
        self.assertEqual(b_get.status_code, 404)

        # FAISS vectorstore files exist on disk under isolated guest directory
        vs_dir = settings.data_dir / "guests" / guest_a / "projects" / project_id / "vectorstore"
        self.assertTrue((vs_dir / "index.faiss").is_file())
        self.assertTrue((vs_dir / "index.pkl").is_file())

        # Delete removes metadata and files
        del_res = self.client.delete(
            f"/api/projects/{project_id}",
            headers={"X-Guest-Session": guest_a},
        )
        self.assertEqual(del_res.status_code, 200)
        self.assertFalse(vs_dir.exists())


if __name__ == "__main__":
    unittest.main()
