"""Text checks on docker-compose.yml and the docs that describe it.

The container runs with host networking so the analyst can reach Ollama on the host's loopback.
These are plain text checks (no PyYAML): the service's network mode, its bind address pass-through,
its healthcheck, and that the retired port-publish setting is gone everywhere (this file included: its
name is split below so the check can't match itself).
"""
import fnmatch
import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMPOSE = ROOT / "docker-compose.yml"
API_DOC = ROOT / "docs" / "api.md"
# Never opened, even if tracked: generated pages and exports hold private health data.
PRIVATE = ("prototype/constellation-*.json", "prototype/constellation-*.html", ".env*", "*/.env*")


def service_lines(name):
    """The non-comment lines of one compose service, comments and trailing comments stripped."""
    lines, inside = [], False
    for raw in COMPOSE.read_text(encoding="utf-8").splitlines():
        line = raw.split(" #", 1)[0].rstrip() if not raw.lstrip().startswith("#") else ""
        if not line:
            continue
        indent = len(line) - len(line.lstrip())
        if indent == 2 and line.strip() == f"{name}:":
            inside = True
            continue
        if inside and indent <= 2:
            break
        if inside:
            lines.append(line)
    return lines


class ComposeService(unittest.TestCase):
    def setUp(self):
        self.lines = service_lines("constellation")
        self.assertTrue(self.lines, "constellation service not found in docker-compose.yml")

    def keys(self):
        return [l.strip().split(":", 1)[0] for l in self.lines if len(l) - len(l.lstrip()) == 4]

    def test_host_network_and_no_ports(self):
        self.assertIn("    network_mode: host", self.lines)
        self.assertNotIn("ports", self.keys())

    def test_api_host_passed_through_with_all_interfaces_default(self):
        self.assertIn("      - CONSTELLATION_API_HOST=${CONSTELLATION_API_HOST:-0.0.0.0}", self.lines)

    def test_healthcheck_targets_loopback_8765(self):
        self.assertIn("healthcheck", self.keys())
        test = [l for l in self.lines if l.strip().startswith("test:")]
        self.assertEqual(len(test), 1)
        self.assertIn("http://127.0.0.1:8765/api/health", test[0])


class Docs(unittest.TestCase):
    def test_api_doc_documents_loopback_switch(self):
        text = API_DOC.read_text(encoding="utf-8")
        self.assertIn("CONSTELLATION_API_HOST=127.0.0.1 docker compose up -d", text)
        self.assertRegex(text, re.compile(r"host network", re.I))

    def test_no_tracked_file_mentions_publish_setting(self):
        try:
            out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True).stdout
        except (OSError, subprocess.CalledProcessError):
            self.skipTest("git unavailable")
        needle = b"CONSTELLATION_API_" + b"PUBLISH"  # split so this file doesn't match itself
        hits = []
        for name in filter(None, out.decode("utf-8").split("\0")):
            if any(fnmatch.fnmatch(name, p) for p in PRIVATE):
                continue
            path = ROOT / name
            if path.is_file() and needle in path.read_bytes():
                hits.append(name)
        self.assertEqual(hits, [])


if __name__ == "__main__":
    unittest.main()
