"""Regression checks for the hardening release: sign-in attempt limit,
cross-site write check, browser security headers, location-lookup switch and
file permissions. Behaviour on a running server is checked separately; these
keep the pieces from being removed by accident."""
from __future__ import annotations

import ast
import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DASH = REPO / "dashboard" / "src"

from lib.apply import build_plan
from lib.common import Params


def _read(rel: str) -> str:
    return (REPO / rel).read_text(encoding="utf-8")


# ── sign-in ──────────────────────────────────────────────────────────────────

def test_login_refuses_after_too_many_failures():
    route = _read("dashboard/src/app/api/auth/login/route.ts")
    assert "loginRetryAfterSeconds" in route and "recordLoginFailure" in route
    assert "status: 429" in route and "Retry-After" in route
    # The limit is consulted before the password is looked at.
    assert route.index("loginRetryAfterSeconds(") < route.index("verifyPassword(password")


def test_login_limit_counts_per_account_and_is_bounded():
    lib = _read("dashboard/src/lib/login-limit.ts")
    per_account = int(re.search(r"MAX_FAILURES_PER_ACCOUNT = (\d+)", lib).group(1))
    assert 3 <= per_account <= 20
    assert "MAX_TRACKED_KEYS" in lib  # memory cannot grow without bound


def test_login_spends_equal_time_for_unknown_accounts():
    route = _read("dashboard/src/app/api/auth/login/route.ts")
    assert "spendPasswordCheckTime(password)" in route
    assert "export function spendPasswordCheckTime" in _read("dashboard/src/lib/auth-users.ts")


# ── cross-site writes ────────────────────────────────────────────────────────

def test_middleware_refuses_cross_site_writes_before_public_routes():
    mw = _read("dashboard/src/middleware.ts")
    body = mw[mw.index("export function middleware"):]
    assert "isCrossSiteWrite(req)" in body
    assert body.index("isCrossSiteWrite(req)") < body.index("isPublicApi(path)")
    assert "sec-fetch-site" in mw and "'origin'" in mw


# ── response headers ─────────────────────────────────────────────────────────

def test_security_headers_are_configured():
    cfg = _read("dashboard/next.config.ts")
    for header in ("Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options",
                   "Referrer-Policy", "Permissions-Policy", "Strict-Transport-Security"):
        assert header in cfg, header
    for directive in ("default-src 'self'", "object-src 'none'", "base-uri 'self'",
                      "form-action 'self'", "frame-ancestors 'self'", "connect-src 'self'"):
        assert directive in cfg, directive
    assert "'unsafe-eval'" not in cfg
    assert re.search(r"source: '/api/[^']+', headers: \[\{ key: 'Cache-Control', value: 'no-store' \}\]", cfg)


def test_runtime_image_carries_no_package_manager():
    docker = _read("dashboard/Dockerfile")
    runner = docker[docker.index("AS runner"):]
    assert "rm -rf /usr/local/lib/node_modules/npm" in runner
    assert "apk upgrade --no-cache" in runner


def test_new_state_files_are_owner_only():
    lib = _read("dashboard/src/lib/state-storage.ts")
    assert "let mode = 0o600" in lib and "writeFileSync(tmp, payload, { mode })" in lib


def test_hsts_only_when_the_request_came_over_https():
    cfg = _read("dashboard/next.config.ts")
    block = cfg[cfg.index("x-forwarded-proto") - 200: cfg.index("Strict-Transport-Security") + 80]
    assert "has:" in block and "value: 'https'" in block


# ── location lookups ─────────────────────────────────────────────────────────

def test_lookup_addresses_live_in_one_place_per_program():
    hits = []
    for path in list(DASH.rglob("*.ts")) + list(DASH.rglob("*.tsx")):
        text = path.read_text(encoding="utf-8")
        if re.search(r"https?://(pro\.)?ip-api\.com", text):
            hits.append(path.relative_to(DASH).as_posix())
    assert hits == ["lib/geo-settings.ts"], hits
    api = _read("api/vpn-api.py")
    fn = api[api.index("def _geo_batch_url"): api.index("def geolocate")]
    rest = api.replace(fn, "")
    assert not re.search(r"https?://(pro\.)?ip-api\.com", rest)


def test_lookup_settings_route_is_for_admins_and_hides_the_key():
    route = _read("dashboard/src/app/api/settings/lookups/route.ts")
    assert route.count("requireApiRole(req, 'admin')") == 2
    assert "redactedGeoSettings()" in route and "loadGeoSettings" not in route


def _api_geo_url(tmp_path, monkeypatch, settings, env=None):
    """Run the API's _geo_batch_url against a state directory."""
    src = _read("api/vpn-api.py")
    tree = ast.parse(src)
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_geo_batch_url")
    ns = {"os": __import__("os"), "json": json, "re": re, "STATE_DIR": str(tmp_path)}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), "vpn-api.py", "exec"), ns)
    for key in ("GEO_LOOKUPS", "GEO_API_KEY"):
        monkeypatch.delenv(key, raising=False)
    for key, value in (env or {}).items():
        monkeypatch.setenv(key, value)
    if settings is not None:
        (tmp_path / "geo_settings.json").write_text(json.dumps(settings))
    return ns["_geo_batch_url"]()


def test_api_lookups_default_on(tmp_path, monkeypatch):
    assert _api_geo_url(tmp_path, monkeypatch, None) == "http://ip-api.com/batch"


def test_api_lookups_off_by_setting_or_environment(tmp_path, monkeypatch):
    assert _api_geo_url(tmp_path, monkeypatch, {"enabled": False}) is None
    (tmp_path / "geo_settings.json").unlink()
    assert _api_geo_url(tmp_path, monkeypatch, None, {"GEO_LOOKUPS": "off"}) is None
    # The stored setting wins over the environment.
    assert _api_geo_url(tmp_path, monkeypatch, {"enabled": True}, {"GEO_LOOKUPS": "off"}) is not None


def test_api_lookups_use_https_with_a_key(tmp_path, monkeypatch):
    url = _api_geo_url(tmp_path, monkeypatch, {"enabled": True, "apiKey": "abc123XYZ"})
    assert url == "https://pro.ip-api.com/batch?key=abc123XYZ"


def test_api_ignores_a_malformed_key(tmp_path, monkeypatch):
    url = _api_geo_url(tmp_path, monkeypatch, {"enabled": True, "apiKey": "x&evil=1 /../"})
    assert url == "http://ip-api.com/batch"


def test_no_dashboard_folder_is_named_like_an_installer_exclude():
    # The installer's file sync skips every folder called geo, data or install,
    # at any depth. A route folder with such a name would silently not ship.
    bad = [p.relative_to(REPO).as_posix() for p in (REPO / "dashboard" / "src").rglob("*")
           if p.is_dir() and p.name in ("geo", "data", "install")]
    assert bad == [], bad


# ── update notice ────────────────────────────────────────────────────────────

def test_update_check_talks_to_one_fixed_address_and_can_be_turned_off():
    lib = _read("dashboard/src/lib/latest-release.ts")
    assert "https://api.github.com/repos/ldcobs/archie/releases/latest" in lib
    assert "UPDATE_CHECK" in lib
    # The link shown to the operator is a constant, never taken from the answer.
    assert "html_url" not in lib


# ── file permissions ─────────────────────────────────────────────────────────

def _plan(mode: str, upgrade: bool):
    p = Params()
    p.mode = mode
    p.server_ip = "203.0.113.10"
    p.server_domain = "" if mode == "A" else "vpn.example.com"
    p.os_id = "ubuntu"
    return build_plan(p, Path("/tmp/staging"), upgrade=upgrade)


def test_state_is_restricted_on_fresh_install_and_upgrade():
    for mode in ("A", "B", "C"):
        for upgrade in (False, True):
            by = {s.name: s for s in _plan(mode, upgrade)}
            assert "restrict-state" in by, (mode, upgrade)
            sh = by["restrict-state"].sh
            assert "chmod 700" in sh and "vpn-api-v3" in sh and "vpn-dashboard-v3/data" in sh
            assert "chmod 600" in sh and "/etc/hysteria/config.yaml" in sh and ".env.production" in sh


def test_hysteria_config_is_installed_root_only():
    for mode in ("A", "B", "C"):
        sh = {s.name: s for s in _plan(mode, False)}["hysteria-config"].sh
        assert "install -m 600" in sh and "config.yaml" in sh
        assert "install -m 644" not in sh.split("config.yaml")[0]


# ── Telegram webhook ─────────────────────────────────────────────────────────

def _telegram_fns(token: str, chat_id: str):
    src = _read("api/vpn_extensions_v3.py")
    tree = ast.parse(src)
    wanted = [n for n in tree.body if isinstance(n, ast.FunctionDef)
              and n.name in ("telegram_webhook_secret", "telegram_webhook_allowed")]
    assert len(wanted) == 2
    ns = {"TELEGRAM_TOKEN": token, "TELEGRAM_CHAT_ID": chat_id}
    exec(compile(ast.Module(body=wanted, type_ignores=[]), "ext", "exec"), ns)
    return ns["telegram_webhook_secret"], ns["telegram_webhook_allowed"]


def test_webhook_refused_when_the_bot_is_not_configured():
    for token, chat in (("", ""), ("123:abc", ""), ("", "42")):
        _, allowed = _telegram_fns(token, chat)
        assert not allowed(None) and not allowed("") and not allowed("anything")


def test_webhook_needs_the_registered_secret():
    secret, allowed = _telegram_fns("123:abc", "42")
    assert len(secret()) == 64 and re.fullmatch(r"[A-Za-z0-9_-]{1,256}", secret())
    assert allowed(secret())
    assert not allowed(None) and not allowed("") and not allowed(secret()[:-1] + "0") and not allowed("42")
    other, _ = _telegram_fns("999:zzz", "42")
    assert other() != secret()


def test_webhook_handler_checks_the_secret_first_and_registers_it():
    api = _read("api/vpn-api.py")
    handler = api[api.index('elif path == "/vpn-api/telegram-webhook":'):]
    assert handler.index("telegram_webhook_allowed(") < handler.index("sender_id")
    assert "X-Telegram-Bot-Api-Secret-Token" in handler
    assert '"secret_token": telegram_webhook_secret()' in api
    ext = _read("api/vpn_extensions_v3.py")
    assert "if not TELEGRAM_CHAT_ID or str(chat_id) != str(TELEGRAM_CHAT_ID)" in ext


# ── accounts and roles ───────────────────────────────────────────────────────

def test_last_owner_cannot_be_disabled_or_demoted():
    route = _read("dashboard/src/app/api/auth/accounts/[id]/route.ts")
    patch = route[route.index("export async function PATCH"): route.index("export async function DELETE")]
    assert "Cannot disable or demote the last owner account" in patch
    assert patch.index("losesOwner") < patch.index("users[idx].role = body.role")
    assert "MIN_PASSWORD_LENGTH" in patch and "Unknown role" in patch


def test_viewers_do_not_get_keys_from_the_inbound_list():
    route = _read("dashboard/src/app/api/inbounds/route.ts")
    assert "roleAtLeast(auth.user.role, 'operator') ? inbounds : withoutSecrets(inbounds)" in route
    for key in ("privateKey", "password", "id", "shortIds"):
        assert f"'{key}'" in route


# ── installer input ──────────────────────────────────────────────────────────

def test_installer_refuses_a_domain_that_is_not_a_domain():
    import subprocess
    script = _read("install/install.sh")
    pattern = re.search(r'"\$DOMAIN" =~ (\S+) \]\]', script).group(1)
    def ok(name: str) -> bool:
        return subprocess.run(["bash", "-c", f'[[ "$1" =~ {pattern} ]]', "_", name]).returncode == 0
    assert ok("vpn.example.com") and ok("a-b.c-d.example.org")
    for bad in ("example", "vpn.example.com; id", "$(id).example.com", "vpn example.com",
                "vpn.example.com/x", "-vpn.example.com", "vpn..example.com", "`id`.example.com"):
        assert not ok(bad), bad
    assert "raise ValueError" in _read("install/wizard/serve.py").split("p.server_domain = str(answers")[1][:400]
    assert "invalid domain name" in _read("install/lib/_driver.py")
