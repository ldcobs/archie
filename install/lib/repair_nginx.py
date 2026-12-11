#!/usr/bin/env python3
"""Correct the web server configuration of an install made by an older version.

An upgrade keeps the existing nginx configuration, so faults in files written
by older versions stay unless they are corrected here:

  * a key's profile link (/v3/api/sub/) was sent to the API, which has no such
    route, so every profile link and QR code answered "not found";
  * the visitor's host was not passed on, so the dashboard refused every
    change, starting with creating the owner account, as cross-site;
  * the WebSocket routes did not pass the server's name to Xray, which then
    answered "not found": no key could connect through the CDN routes
    (0.1.15 and older).

Only those lines change. A file that is already right is left alone.

Usage: repair_nginx.py <path to conf.d/archie.conf>
"""
from __future__ import annotations

import sys
from pathlib import Path

_SUB = (
    ("location /v3/api/sub/ { proxy_pass http://archie_api; }",
     "location /v3/api/sub/ { proxy_pass http://archie_dashboard; }"),
    ("location /v3/api/sub/ { auth_basic off; proxy_pass http://archie_api; }",
     "location /v3/api/sub/ { auth_basic off; proxy_pass http://archie_dashboard; }"),
)
_HOST = "    proxy_set_header Host $http_host;"
_WS_OLD = 'proxy_set_header Connection "upgrade"; }'
_WS_NEW = 'proxy_set_header Connection "upgrade"; proxy_set_header Host $host; proxy_read_timeout 86400s; }'


def repair(text: str) -> str:
    for old, new in _SUB:
        text = text.replace(old, new)
    has_host = _HOST.strip() in text
    out: list[str] = []
    for line in text.split("\n"):
        if "location /" in line and "-ws " in line and line.rstrip().endswith(_WS_OLD):
            line = line.rstrip()[: -len(_WS_OLD)] + _WS_NEW
        out.append(line)
        if has_host:
            continue
        # The TLS server block is the one browsers reach; its ssl_ciphers line
        # sits just above the locations.
        if line.strip().startswith("ssl_ciphers "):
            out.append(_HOST)
    return "\n".join(out)


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__)
        return 2
    path = Path(argv[1])
    if not path.is_file():
        return 0
    before = path.read_text(encoding="utf-8")
    after = repair(before)
    if after != before:
        path.write_text(after, encoding="utf-8")
        print(f"corrected {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
