"""The dashboard's "Software" page reads a file written at release time.

It must describe this version and exactly the packages in the lock file, and
the page that serves it must require a signed-in account.
"""
from __future__ import annotations

import re
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
INVENTORY = ROOT / "dashboard" / "src" / "lib" / "software-inventory.json"
SEVERITIES = {"critical", "high", "moderate", "low", "info"}


def test_inventory_matches_version_and_lock_file():
    run = subprocess.run([sys.executable, str(ROOT / "build" / "software_inventory.py"), "--check"],
                         capture_output=True, text=True)
    assert run.returncode == 0, run.stdout + run.stderr


def test_inventory_shape():
    data = json.loads(INVENTORY.read_text(encoding="utf-8"))
    assert data["advisoriesCheckedOn"][:2] == "20" and len(data["advisoriesCheckedOn"]) == 10
    assert set(data["advisoryCounts"]) == SEVERITIES
    counted = {s: 0 for s in SEVERITIES}
    for comp in data["components"]:
        assert comp["name"] and comp["version"] and comp["license"]
        for adv in comp["advisories"]:
            assert adv["severity"] in SEVERITIES
            assert adv["id"] and adv["title"]
            assert adv["url"].startswith("https://github.com/advisories/")
            counted[adv["severity"]] += 1
    assert counted == data["advisoryCounts"]
    assert any(c["name"] == "next" and c["direct"] for c in data["components"])


def test_inventory_is_served_only_through_a_guarded_route():
    src = ROOT / "dashboard" / "src"
    routes = ["app/api/software/route.ts", "app/api/software/update/route.ts"]
    for route in routes:
        assert "requireApiRole(req, 'viewer')" in (src / route).read_text(encoding="utf-8"), route
    # The page must fetch it, not import it: an import would put the package
    # list into a script file that is served without signing in. Besides the
    # two signed-in routes, one server-side file reads it, for the version only.
    files = {p.relative_to(src).as_posix(): p.read_text(encoding="utf-8", errors="ignore") for p in src.rglob("*.ts*")}
    importers = sorted(name for name, text in files.items() if "software-inventory.json" in text)
    assert importers == sorted(routes + ["lib/product-version.ts"]), importers
    version_file = files["lib/product-version.ts"]
    assert sorted(re.findall(r"\binventory\.(\w+)", version_file)) == ["json", "version"]
    # That file, and the server code built on it, stay out of the browser:
    # a file marked for the browser may take types from them, nothing else.
    for name, text in files.items():
        if "'use client'" not in text:
            continue
        assert "product-version" not in text, name
        for line in text.splitlines():
            if "lib/nodes'" in line and line.lstrip().startswith("import"):
                assert line.lstrip().startswith("import type"), f"{name}: {line.strip()}"


def test_no_high_or_critical_advisory_ships_without_a_written_assessment():
    """Release rule: fix it, or say in plain words why it ships (build/advisory_notes.json)."""
    data = json.loads(INVENTORY.read_text(encoding="utf-8"))
    unanswered = [f"{c['name']} {c['version']}: {a['id']} ({a['severity']})"
                  for c in data["components"] for a in c["advisories"]
                  if a["severity"] in ("critical", "high") and not a.get("note", "").strip()]
    assert not unanswered, "fix these or add an assessment, then run make inventory:\n" + "\n".join(unanswered)
