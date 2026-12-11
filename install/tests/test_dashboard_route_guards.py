"""Every dashboard API handler checks the caller's role itself.

The middleware only tests that a session cookie is present, not that it is
valid, so a handler without its own check is reachable by anyone who sends a
cookie of that name. This test reads the route sources and fails for any
handler that has no role check and is not on the short public list below.
"""

from __future__ import annotations

import re
from pathlib import Path

API = Path(__file__).resolve().parents[2] / "dashboard" / "src" / "app" / "api"

# Handlers that are public on purpose. Each one authenticates by something
# other than the session (a token in the path, or it is the login flow itself).
PUBLIC = {
    ("auth/login", "POST"),          # creates the session
    ("auth/logout", "POST"),         # only clears the caller's own cookie
    ("auth/setup", "POST"),          # first-run owner creation; refuses once an owner exists
    ("invite/page/[token]", "GET"),  # invitation token in the path
    ("invite/qr/[token]", "GET"),
    ("invite/redeem", "POST"),       # invitation token in the body
    ("sub/[token]", "GET"),          # subscription token in the path
    ("wg-config/[token]", "GET"),    # WireGuard config token in the path
    ("node/sync", "POST"),           # per-node bearer token; 404 unless the server was joined as a node
    ("node/adopt", "POST"),          # takeover password, attempts limited; 404 unless the server is a node
    ("node/tick", "POST"),           # the server's own one-minute call; takes no input, only makes a due send happen
}

_HANDLER = re.compile(r"(?m)^export (?:async )?function (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b")
_CHECK = re.compile(r"requireApiRole\(\s*\w+|getSessionUserFromRequest\(\s*\w+")


def _handlers():
    for route in sorted(API.rglob("route.ts")):
        name = route.parent.relative_to(API).as_posix()
        parts = _HANDLER.split(route.read_text(encoding="utf-8"))
        for i in range(1, len(parts), 2):
            yield name, parts[i], parts[i + 1]


def test_routes_are_found():
    assert len(list(_handlers())) >= 60


def test_every_handler_checks_the_role_or_is_explicitly_public():
    unguarded = sorted(
        f"{method} /api/{name}"
        for name, method, body in _handlers()
        if not _CHECK.search(body) and (name, method) not in PUBLIC
    )
    assert unguarded == [], (
        "handlers without a role check (add requireApiRole, or list them as "
        f"public with the reason): {unguarded}"
    )


def test_public_list_has_no_stale_entries():
    present = {(name, method) for name, method, _ in _handlers()}
    assert PUBLIC <= present, sorted(PUBLIC - present)


def test_middleware_lets_only_known_paths_through_without_a_session():
    """A new public path in the middleware must be a deliberate change here too."""
    src = (API.parents[1] / "middleware.ts").read_text(encoding="utf-8")
    public_api = re.search(r"function isPublicApi\(.*?\n}\n", src, re.S).group(0)
    patterns = sorted(re.findall(r"/\^?\\?/?api[^\s)]*|'/api/[^']*'", public_api))
    assert len(patterns) == 7, patterns


def test_image_optimisation_service_is_off_and_refused():
    """It is reachable before login and the dashboard does not need it."""
    root = API.parents[2]
    config = (root / "next.config.ts").read_text(encoding="utf-8")
    assert re.search(r"images:\s*\{\s*unoptimized:\s*true\s*\}", config)
    assert "poweredByHeader: false" in config
    mw = (root / "src" / "middleware.ts").read_text(encoding="utf-8")
    assert mw.index("'/_next/image'") < mw.index("path.startsWith('/_next')")
    matcher = re.search(r"matcher:\s*\[(.*?)\]", mw, re.S).group(1)
    assert "_next/image" not in matcher, "the matcher must not exempt the image service"


def test_next_is_not_on_a_release_line_with_known_critical_advisories():
    import json

    lock = json.loads((API.parents[2] / "package-lock.json").read_text(encoding="utf-8"))
    version = tuple(int(x) for x in lock["packages"]["node_modules/next"]["version"].split(".")[:3])
    assert version >= (16, 4, 6), version


def test_node_route_refuses_before_it_reads_anything():
    """The node route is reachable without a session, so its own two checks must come first."""
    src = (API / "node" / "sync" / "route.ts").read_text(encoding="utf-8")
    role, token, body, apply_ = (src.index(m) for m in ("nodeRole()", "tokenMatches(", "req.json()", "applyKeySyncLive("))
    assert role < token < body < apply_
    assert "status: 404" in src[role:token] and "status: 401" in src[token:body]


def test_node_adopt_refuses_before_it_reads_anything():
    """Reachable without a session: not-a-node and the attempt limit come before the body."""
    src = (API / "node" / "adopt" / "route.ts").read_text(encoding="utf-8")
    role, limit, body, adopt = (src.index(m) for m in ("nodeRole()", "loginRetryAfterSeconds(", "req.json()", "adoptNewMain("))
    assert role < limit < body < adopt
    assert "status: 404" in src[role:limit] and "status: 429" in src[limit:body]
    assert "recordLoginFailure(" in src[adopt:]


def test_node_tick_takes_no_input():
    src = (API / "node" / "tick" / "route.ts").read_text(encoding="utf-8")
    assert "export async function POST()" in src and "req" not in src.split("export async function POST()")[1]
