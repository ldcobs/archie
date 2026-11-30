#!/usr/bin/env python3
"""Write the software inventory the dashboard shows under "Software".

The inventory lists the product version and every software package bundled
into the dashboard image, with its licence and the security advisories known
for that exact version on the day the file is written.

    build/software_inventory.py           write the file (asks the package
                                          registry for advisories; needs network)
    build/software_inventory.py --check   no network: fail if the file does not
                                          match the product version and the
                                          lock file (run by the test suite)

Run it whenever the version or dashboard/package-lock.json changes.
"""
from __future__ import annotations

import datetime
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DASH = ROOT / "dashboard"
OUT = DASH / "src" / "lib" / "software-inventory.json"
NOTES = ROOT / "build" / "advisory_notes.json"
SEVERITIES = ("critical", "high", "moderate", "low", "info")


def advisory_notes() -> dict[str, str]:
    """Advisory id -> what Archie says about it, shown to the operator.

    An advisory that cannot be fixed before a release needs an entry here:
    one or two plain sentences on whether it can be reached in Archie and
    what is planned. The test suite refuses a high or critical advisory
    without one.
    """
    if not NOTES.is_file():
        return {}
    return {k: v for k, v in json.loads(NOTES.read_text(encoding="utf-8")).items() if not k.startswith("_")}


def product_version() -> str:
    match = re.search(r"^VERSION \?= (\S+)$", (ROOT / "Makefile").read_text(encoding="utf-8"), re.M)
    if not match:
        sys.exit("Makefile has no VERSION line")
    return match.group(1)


def bundled_components() -> dict[str, dict]:
    """Lock-file path -> component, for what ends up in the production image."""
    lock = json.loads((DASH / "package-lock.json").read_text(encoding="utf-8"))
    direct = set(json.loads((DASH / "package.json").read_text(encoding="utf-8")).get("dependencies", {}))
    out: dict[str, dict] = {}
    for path, meta in lock["packages"].items():
        if not path or meta.get("dev"):
            continue
        # Pre-built binaries for other operating systems are never installed.
        if meta.get("os") and "linux" not in meta["os"]:
            continue
        name = path.rsplit("node_modules/", 1)[-1]
        out[path] = {
            "name": name,
            "version": meta.get("version", ""),
            "license": meta.get("license") or "not stated",
            "direct": path == f"node_modules/{name}" and name in direct,
            "advisories": [],
        }
    return out


def merged(components: dict[str, dict]) -> list[dict]:
    """One row per name and version, however many times it is nested."""
    rows: dict[tuple[str, str], dict] = {}
    for comp in components.values():
        key = (comp["name"], comp["version"])
        row = rows.setdefault(key, {**comp, "advisories": []})
        row["direct"] = row["direct"] or comp["direct"]
        known = {a["id"] for a in row["advisories"]}
        row["advisories"] += [a for a in comp["advisories"] if a["id"] not in known]
    for row in rows.values():
        row["advisories"].sort(key=lambda a: (SEVERITIES.index(a["severity"]), a["id"]))
    return sorted(rows.values(), key=lambda r: (not r["direct"], r["name"].lower(), r["version"]))


def attach_advisories(components: dict[str, dict]) -> None:
    run = subprocess.run(["npm", "audit", "--omit=dev", "--json"], cwd=DASH, capture_output=True, text=True)
    try:
        report = json.loads(run.stdout)
    except json.JSONDecodeError:
        sys.exit(f"npm audit gave no usable answer:\n{run.stderr[:400]}")
    if "vulnerabilities" not in report:
        sys.exit(f"npm audit failed: {json.dumps(report)[:400]}")
    for name, entry in report["vulnerabilities"].items():
        own = [v for v in entry.get("via", []) if isinstance(v, dict) and v.get("name") == name]
        fix = entry.get("fixAvailable")
        if isinstance(fix, dict):
            fix_text = f"fixed in {fix.get('name')} {fix.get('version')}; not yet in an Archie release"
        elif fix:
            fix_text = "a fixed version exists; not yet in an Archie release"
        else:
            fix_text = "no fixed version has been published yet"
        notes = advisory_notes()
        for node in entry.get("nodes", []):
            if node not in components:
                continue
            for adv in own:
                severity = adv.get("severity") if adv.get("severity") in SEVERITIES else "info"
                url = adv.get("url", "")
                advisory_id = url.rstrip("/").rsplit("/", 1)[-1] or str(adv.get("source", ""))
                components[node]["advisories"].append({
                    "id": advisory_id,
                    "note": notes.get(advisory_id, ""),
                    "severity": severity,
                    "title": adv.get("title", ""),
                    "url": url,
                    "affected": adv.get("range", ""),
                    "fix": fix_text,
                })


def write() -> None:
    components = bundled_components()
    attach_advisories(components)
    rows = merged(components)
    counts = {s: 0 for s in SEVERITIES}
    for row in rows:
        for adv in row["advisories"]:
            counts[adv["severity"]] += 1
    inventory = {
        "schema": 1,
        "product": "Archie",
        "version": product_version(),
        "advisoriesCheckedOn": datetime.date.today().isoformat(),
        "advisorySource": "GitHub Advisory Database, read through npm audit",
        "advisoryCounts": counts,
        "components": rows,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(inventory, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    with_adv = sum(1 for r in rows if r["advisories"])
    print(f"wrote {OUT.relative_to(ROOT)}: version {inventory['version']}, {len(rows)} components, "
          f"{with_adv} with advisories {dict((k, v) for k, v in counts.items() if v)}")


def check() -> list[str]:
    if not OUT.is_file():
        return [f"{OUT.relative_to(ROOT)} is missing"]
    inventory = json.loads(OUT.read_text(encoding="utf-8"))
    problems = []
    if inventory.get("version") != product_version():
        problems.append(f"inventory is for version {inventory.get('version')}, product is {product_version()}")
    want = {(r["name"], r["version"]) for r in merged(bundled_components())}
    have = {(r["name"], r["version"]) for r in inventory.get("components", [])}
    for name, version in sorted(want - have):
        problems.append(f"missing from the inventory: {name} {version}")
    for name, version in sorted(have - want):
        problems.append(f"in the inventory but not in the lock file: {name} {version}")
    return problems


if __name__ == "__main__":
    if "--check" in sys.argv[1:]:
        found = check()
        for line in found:
            print(line)
        if found:
            print("Run build/software_inventory.py to refresh the inventory.")
        sys.exit(1 if found else 0)
    write()
