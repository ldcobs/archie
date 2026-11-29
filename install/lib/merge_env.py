#!/usr/bin/env python3
"""Add settings a newer release introduced to an existing ``.env``.

Usage: merge_env.py NEW_ENV LIVE_ENV

Every value already in LIVE_ENV is kept exactly as it is. A key that exists
only in NEW_ENV is appended. Prints key names only, never values.
"""

from __future__ import annotations

import os
import sys


def _keys(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        out.setdefault(stripped.split("=", 1)[0].strip(), line)
    return out


def merge(new_text: str, live_text: str) -> tuple[str, list[str]]:
    """Return (merged text, names of the keys that were added)."""
    live = _keys(live_text)
    missing = [(k, line) for k, line in _keys(new_text).items() if k not in live]
    if not missing:
        return live_text, []
    body = live_text if live_text.endswith("\n") or not live_text else live_text + "\n"
    body += "\n# ── added by an upgrade ──\n" + "".join(line + "\n" for _, line in missing)
    return body, [k for k, _ in missing]


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    new_path, live_path = argv[1], argv[2]
    with open(new_path, encoding="utf-8") as fh:
        new_text = fh.read()
    with open(live_path, encoding="utf-8") as fh:
        live_text = fh.read()
    merged, added = merge(new_text, live_text)
    if added:
        mode = os.stat(live_path).st_mode & 0o777
        tmp = live_path + ".upgrade-tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(merged)
        os.replace(tmp, live_path)
    print("settings added: " + (", ".join(added) if added else "none"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
