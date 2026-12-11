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


def _find_xray_pid_fn():
    """The API's process lookup, taken out of the module so it runs without the server."""
    import ast
    import os as _os
    src = _read("api/vpn-api.py")
    fn = next(n for n in ast.parse(src).body
              if isinstance(n, ast.FunctionDef) and n.name == "_find_xray_pid")
    ns = {"os": _os}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), "vpn-api.py", "exec"), ns)
    return ns["_find_xray_pid"]


def _fake_proc(tmp_path, procs):
    """procs: {pid: (argv list, parent pid)} written as a /proc look-alike."""
    for pid, (argv, ppid) in procs.items():
        d = tmp_path / str(pid)
        d.mkdir()
        (d / "cmdline").write_bytes(b"\x00".join(a.encode() for a in argv) + b"\x00")
        (d / "stat").write_text(f"{pid} ({argv[0].rsplit('/', 1)[-1][:15]}) S {ppid} 1 1 0 -1 0")
    (tmp_path / "self").mkdir()
    return str(tmp_path)


def test_xray_lookup_ignores_processes_that_only_name_an_xray_file(tmp_path):
    """A restart signals the process this lookup returns. A shell, an editor or
    a log viewer that names Xray's config must never be picked, even when its
    PID is lower than the server's (that stopped the admin's own session and
    left Xray running the old config while the API reported success)."""
    find = _find_xray_pid_fn()
    root = _fake_proc(tmp_path, {
        120: (["bash", "-c", "sha256sum /usr/local/etc/xray/config.json; systemctl show xray -p Restart; run"], 100),
        130: (["nano", "/usr/local/etc/xray/config.json"], 120),
        140: (["tail", "-f", "/var/log/xray/access.log", "config", "run"], 120),
        150: (["/usr/local/bin/xray", "run", "-test", "-config", "/tmp/candidate.json"], 900),
        900: (["/usr/local/bin/xray", "run", "-config", "/usr/local/etc/xray/config.json"], 1),
    })
    assert find(root) == 900


def test_xray_lookup_prefers_the_service_over_another_xray(tmp_path):
    find = _find_xray_pid_fn()
    root = _fake_proc(tmp_path, {
        300: (["xray", "run", "-c", "/tmp/client.json"], 250),
        900: (["/usr/local/bin/xray", "run", "-config", "/usr/local/etc/xray/config.json"], 1),
    })
    assert find(root) == 900


def test_xray_lookup_accepts_the_older_start_form_and_reports_none(tmp_path):
    find = _find_xray_pid_fn()
    root = _fake_proc(tmp_path, {700: (["/usr/local/bin/xray", "-config", "/usr/local/etc/xray/config.json"], 1)})
    assert find(root) == 700
    empty = tmp_path / "empty"
    empty.mkdir()
    assert find(str(empty)) is None
    assert find(str(tmp_path / "missing")) is None


def _gateway_rule_fns(domain: str):
    """The API's gateway rule helpers, taken out of the module so they run without the server."""
    import ast
    src = _read("api/vpn-api.py")
    wanted = ("_keep_own_domain_direct", "_set_gateway_keys")
    fns = [n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef) and n.name in wanted]
    ns = {"SERVER_DOMAIN": domain, "_GW_FIXED_TAGS": ("api", "block", "direct"),
          "_OWN_DOMAIN_RULE_TAG": "own-domain"}
    exec(compile(ast.Module(body=fns, type_ignores=[]), "vpn-api.py", "exec"), ns)
    return ns["_keep_own_domain_direct"], ns["_set_gateway_keys"]


def _base_rules():
    return [{"type": "field", "inboundTag": ["api"], "outboundTag": "api"},
            {"type": "field", "ip": ["geoip:private"], "outboundTag": "block"}]


def test_own_domain_rule_stays_first_for_any_key_on_any_gateway():
    _, set_keys = _gateway_rule_fns("vpn.example.org")
    cfg = {"routing": {"rules": _base_rules()}}
    assignments = {}
    assert set_keys(cfg, assignments, "home", ["anna"]) is True
    assert set_keys(cfg, assignments, "office", ["boris", "carla"]) is True
    assert set_keys(cfg, assignments, "office", ["anna", "carla"]) is True   # anna moves, boris leaves
    rules = cfg["routing"]["rules"]
    assert rules[0] == {"type": "field", "ruleTag": "own-domain",
                        "domain": ["domain:vpn.example.org"], "outboundTag": "direct"}
    assert sum(1 for r in rules if r.get("ruleTag") == "own-domain") == 1
    users = {u: r["outboundTag"] for r in rules for u in r.get("user", [])}
    assert users == {"anna": "office", "carla": "office"}
    assert rules[-2:] == _base_rules()
    assert set_keys(cfg, assignments, "office", ["anna", "carla"]) is False  # nothing to change


def test_own_domain_rule_is_put_back_first_and_keeps_added_names():
    keep, _ = _gateway_rule_fns("vpn.example.org")
    rules = [{"type": "field", "user": ["anna"], "outboundTag": "home"},
             {"type": "field", "ruleTag": "own-domain", "domain": ["domain:example.org"], "outboundTag": "direct"},
             *_base_rules()]
    assert keep(rules) is True
    assert rules[0]["ruleTag"] == "own-domain"
    assert rules[0]["domain"] == ["domain:example.org", "domain:vpn.example.org"]
    assert rules[1]["user"] == ["anna"]
    assert keep(rules) is False


def test_own_domain_rule_goes_away_with_the_last_gateway_key_and_needs_a_name():
    keep, set_keys = _gateway_rule_fns("vpn.example.org")
    cfg = {"routing": {"rules": _base_rules()}}
    assignments = {}
    set_keys(cfg, assignments, "home", ["anna"])
    assert set_keys(cfg, assignments, "home", []) is True
    assert cfg["routing"]["rules"] == _base_rules() and assignments == {}

    keep_no_name, _ = _gateway_rule_fns("")
    rules = [{"type": "field", "user": ["anna"], "outboundTag": "home"}, *_base_rules()]
    assert keep_no_name(rules) is False          # a server with no name has nothing to protect
    assert rules[0]["user"] == ["anna"]


# ── WireGuard clients across servers (api/vpn-api.py) ───────────────────────

def _api_wg(tmp_path):
    """The WireGuard functions of the API, with the host commands recorded instead of run."""
    import ast, datetime, json, os, re, shutil, tempfile, time, types
    src = _read("api/vpn-api.py")
    tree = ast.parse(src)
    names = {"_wg_clients", "_wg_valid_clients", "_wg_running", "_wg_address", "_wg_apply", "wg_info", "wg_sync"}
    keep = [n for n in tree.body if (isinstance(n, ast.FunctionDef) and n.name in names)
            or (isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "").startswith("_WG_"))]
    calls, state = [], {"peers": {}}
    (tmp_path / "wg0.conf").write_text("[Interface]\nPrivateKey = not-read\nAddress = 10.7.0.1/24\nListenPort = 51820\n")

    def run(*args):
        calls.append(args)
        out = ""
        if args[:3] == ("wg", "show", "wg0") and args[3] == "allowed-ips":
            out = "".join(f"{k}\t{' '.join(v)}\n" for k, v in state["peers"].items())
        elif args[:3] == ("wg", "show", "wg0") and args[3] == "public-key":
            out = "S" * 43 + "=\n"
        elif args[:3] == ("wg", "show", "wg0") and args[3] == "listen-port":
            out = "51820\n"
        elif args[:2] == ("wg", "set"):
            if "remove" in args:
                state["peers"].pop(args[4], None)
            else:
                state["peers"][args[4]] = [args[args.index("allowed-ips") + 1]]
        return types.SimpleNamespace(returncode=0, stdout=out, stderr="")

    ns = {"re": re, "json": json, "os": os, "time": time, "datetime": datetime, "_tempfile": tempfile, "_shutil": shutil,
          "WG_IF": "wg0", "WG_CONF": str(tmp_path / "wg0.conf"), "WG_CLIENTS": str(tmp_path / "clients.json"),
          "WG_SYNCED": str(tmp_path / "clients.synced"), "_wg_run": run}
    exec(compile(ast.Module(body=keep, type_ignores=[]), "vpn-api.py", "exec"), ns)
    return ns, calls, state


def _wg_client(name, n, ip):
    key = lambda c: c * 43 + "="
    return {"name": name, "private": key(chr(ord("a") + n)), "public": key(chr(ord("A") + n)), "psk": key(str(n)), "ip": ip}


def test_wireguard_sync_makes_a_node_carry_the_mains_clients(tmp_path):
    import json, os
    ns, calls, state = _api_wg(tmp_path)
    hand_made = "H" * 43 + "="
    state["peers"][hand_made] = ["10.7.0.9/32"]                       # a peer made by hand on the node
    anna, boris = _wg_client("anna", 1, "10.7.0.2"), _wg_client("boris", 2, "10.7.0.4")

    info = ns["wg_info"]()
    assert info["ok"] and info["address"] == "10.7.0.1/24" and info["publicKey"] == "S" * 43 + "=" and info["synced"] is False

    r = ns["wg_sync"]([anna, boris])
    assert r["ok"] and r["applied"] == 2 and r["removed"] == 0
    assert state["peers"][anna["public"]] == ["10.7.0.2/32"] and state["peers"][boris["public"]] == ["10.7.0.4/32"]
    assert json.loads((tmp_path / "clients.json").read_text()) == [anna, boris]
    assert oct((tmp_path / "clients.json").stat().st_mode & 0o777) == "0o600"
    assert (tmp_path / "clients.synced").exists() and ns["wg_info"]()["synced"] is True
    # The preshared key goes through a file that is removed again, never the command line.
    sets = [c for c in calls if c[:2] == ("wg", "set") and "preshared-key" in c]
    assert len(sets) == 2 and all(not os.path.exists(c[c.index("preshared-key") + 1]) for c in sets)
    assert all(anna["psk"] not in c for c in calls)

    # The same list again changes nothing on the interface.
    calls.clear()
    assert ns["wg_sync"]([anna, boris])["ok"]
    assert not [c for c in calls if c[:2] == ("wg", "set")]

    # A peer lost from the interface (WireGuard restarted) is put back by the next list.
    state["peers"].pop(anna["public"])
    assert ns["wg_sync"]([anna, boris])["ok"] and anna["public"] in state["peers"]

    # A client the main no longer has comes off; the hand-made peer stays.
    r = ns["wg_sync"]([boris])
    assert r["ok"] and r["removed"] == 1
    assert anna["public"] not in state["peers"] and hand_made in state["peers"]

    # An empty list takes off the main's clients only.
    assert ns["wg_sync"]([])["ok"]
    assert list(state["peers"]) == [hand_made]


def test_wireguard_sync_leaves_what_was_made_on_the_server(tmp_path):
    import json
    ns, calls, state = _api_wg(tmp_path)
    local = _wg_client("local", 5, "10.7.0.5")
    (tmp_path / "clients.json").write_text(json.dumps([local]))
    state["peers"][local["public"]] = ["10.7.0.5/32"]
    anna = _wg_client("anna", 1, "10.7.0.2")
    clash = _wg_client("clash", 3, "10.7.0.5")          # the address the local client holds
    outside = _wg_client("outside", 4, "10.8.0.7")      # not in this server's network
    own = _wg_client("own", 6, "10.7.0.1")              # the server's own address

    r = ns["wg_sync"]([anna, clash, outside, own])
    assert r["ok"] is False and r["applied"] == 1 and r["removed"] == 0 and len(r["errors"]) == 3
    assert state["peers"][local["public"]] == ["10.7.0.5/32"]          # first list: nothing made here is removed
    assert json.loads((tmp_path / "clients.json.before-sync").read_text()) == [local]
    assert set(state["peers"]) == {local["public"], anna["public"]}


def test_wireguard_sync_refuses_a_list_it_cannot_trust(tmp_path):
    ns, calls, state = _api_wg(tmp_path)
    good = _wg_client("anna", 1, "10.7.0.2")
    for bad in (
        "not a list",
        [dict(good, name="a b; rm -rf /")],
        [dict(good, public="short")],
        [dict(good, private="x" * 44)],
        [dict(good, ip="10.7.0.2/0")],
        [dict(good, ip="999.1.1.1")],
        [good, dict(_wg_client("anna", 2, "10.7.0.3"))],          # the same name twice
        [good, dict(_wg_client("boris", 2, "10.7.0.2"))],         # the same address twice
    ):
        r = ns["wg_sync"](bad)
        assert r["ok"] is False and r["error"], bad
    assert not [c for c in calls if c[:2] == ("wg", "set")]
    assert not (tmp_path / "clients.json").exists()


def test_wireguard_routes_need_the_api_token():
    api = _read("api/vpn-api.py")
    get = api.split('elif path == "/vpn-api/wireguard/clients":')[1][:200]
    assert "self._require_auth()" in get
    post = api.split("def do_POST(self):")[1]
    assert post.index("self._require_auth()") < post.index('"/vpn-api/wireguard/sync"')
    # The interface file holds the server's private key: only its Address line is read.
    assert api.count("open(WG_CONF)") == 1 and "Address" in api.split("open(WG_CONF)")[1][:120]
