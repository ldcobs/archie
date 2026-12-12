"""Upgrade mode: the program is replaced, the running system's keys, users and
settings are not."""

from __future__ import annotations

import json
from pathlib import Path

from lib import detect
from lib.apply import build_plan
from lib.common import Params
from lib.merge_env import merge


def _params(mode: str = "A") -> Params:
    p = Params()
    p.mode = mode
    p.server_ip = "203.0.113.9"
    p.server_domain = "" if mode == "A" else "vpn.example.com"
    p.os_id = "ubuntu"
    return p


def _plan(mode: str = "A", upgrade: bool = True):
    return build_plan(_params(mode), Path("/tmp/staging"), upgrade=upgrade)


def test_upgrade_starts_with_a_backup_of_keys_and_users():
    first = _plan()[0]
    assert first.name == "upgrade-backup"
    assert not first.allow_fail
    for path in ("/usr/local/etc/xray/config.json", "/etc/wireguard", "/etc/hysteria",
                 "/opt/archie/.env", "vpn-dashboard-v3/data"):
        assert path in first.sh
    assert "umask 077" in first.sh


def test_upgrade_never_replaces_live_protocol_config_or_certificates():
    for mode in ("A", "B", "C"):
        names = {s.name for s in _plan(mode)}
        assert not names & {"xray-config", "hysteria-config", "hysteria-cert", "wg-config",
                            "cf-origin-cert", "cf-cert-validate", "le-issue"}, mode
        cmds = " ".join(s.sh for s in _plan(mode) if s.name != "upgrade-backup")
        assert "/usr/local/etc/xray/config.json" not in cmds
        assert "/etc/wireguard/wg0.conf" not in cmds


def test_upgrade_sync_keeps_settings_and_data():
    sync = next(s for s in _plan() if s.name == "sync-stack")
    for kept in (".env", "vpn-api-v3/*.json", "vpn-dashboard-v3/data/", "state/",
                 "data/", "nginx/", "ssh-geo-allow.json", "web-cloudflare-only.json", "geo/"):
        assert f"--exclude '{kept}'" in sync.sh or f"--exclude {kept}" in sync.sh, kept
    assert "--delete-excluded" not in sync.sh


def test_upgrade_adds_missing_settings_files_without_overwriting():
    seed = next(s for s in _plan() if s.name == "seed-missing")
    assert "--ignore-existing" in seed.sh
    assert "merge_env.py" in seed.sh


def test_upgrade_still_rebuilds_and_restarts_the_program():
    names = [s.name for s in _plan()]
    for needed in ("systemd-units", "xray-test", "host-services", "compose-up", "poller-timer"):
        assert needed in names


def test_fresh_plan_is_unchanged_by_the_upgrade_option():
    fresh = [s.name for s in _plan(upgrade=False)]
    assert "upgrade-backup" not in fresh and "seed-missing" not in fresh
    assert {"xray-config", "wg-config", "hysteria-config"} <= set(fresh)


def test_merge_env_keeps_every_existing_value_and_adds_new_keys():
    live = "# Mode: A\nAUTH_SECRET=live-value\nSERVER_IP=1.2.3.4\n"
    new = "AUTH_SECRET=generated\nSERVER_IP=9.9.9.9\nNEW_SETTING=on\n"
    merged, added = merge(new, live)
    assert added == ["NEW_SETTING"]
    assert merged.startswith(live)
    assert "AUTH_SECRET=live-value" in merged and "generated" not in merged
    assert "NEW_SETTING=on" in merged
    assert merge(new, merged) == (merged, [])


def test_existing_install_counts_users_and_reads_mode(tmp_path, monkeypatch):
    (tmp_path / ".env").write_text("# Archie\n# Mode: C   Generated for server x\nA=1\n")
    cfg = {"inbounds": [{"settings": {"clients": [{"email": "a"}, {"email": "b"}]}},
                        {"settings": {}}, {"settings": {"clients": [{"email": "a"}]}}]}
    monkeypatch.setattr(detect, "existing_xray_config", lambda: json.dumps(cfg))
    assert detect.existing_install(str(tmp_path)) == {"present": True, "users": 3, "mode": "C"}
    monkeypatch.setattr(detect, "existing_xray_config", lambda: "")
    assert detect.existing_install(str(tmp_path))["present"] is False
    assert detect.existing_install(str(tmp_path / "none"))["present"] is False


def test_fresh_sync_keeps_issued_certificates():
    sync = next(s for s in _plan("C", upgrade=False) if s.name == "sync-stack")
    assert "--exclude data/" in sync.sh


def test_cloudflare_certificate_step_clears_directories_left_by_docker():
    step = next(s for s in _plan("B", upgrade=False) if s.name == "cf-origin-cert")
    assert step.sh.index("rm -rf") < step.sh.index("install -m 644")


# ── switching a host to Cloudflare mode ──────────────────────────────────────
# The compose file bind-mounts the Cloudflare certificate paths in every mode
# that runs the web server. Where a path does not exist, Docker creates an
# empty DIRECTORY there, so a host that ran another mode first can have
# directories exactly where Cloudflare mode needs files. These tests run the
# real certificate step against a scratch directory for each starting point.

import os
import subprocess

import pytest


def _run_cf_cert_step(tmp_path, prepare):
    etc_ssl = tmp_path / "etc-ssl"
    etc_ssl.mkdir()
    staging = tmp_path / "staging"
    (staging / "host").mkdir(parents=True)
    (staging / "host" / "cloudflare-origin.pem").write_text("NEW CERT\n")
    (staging / "host" / "cloudflare-origin.key").write_text("NEW KEY\n")
    prepare(etc_ssl)
    step = next(s for s in build_plan(_params("B"), staging) if s.name == "cf-origin-cert")
    assert "/etc/ssl/" in step.sh
    done = subprocess.run(["bash", "-c", step.sh.replace("/etc/ssl/", f"{etc_ssl}/")],
                          capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    return etc_ssl


def _nothing(etc_ssl):
    """Direct mode first: no web server ran, the paths do not exist."""


def _docker_directories(etc_ssl):
    """Direct-TLS mode first: Docker created a directory at each path."""
    (etc_ssl / "cloudflare-origin.pem").mkdir()
    (etc_ssl / "cloudflare-origin.key").mkdir()


def _directories_holding_a_misplaced_copy(etc_ssl):
    """An earlier installer already dropped the files inside the directories."""
    _docker_directories(etc_ssl)
    (etc_ssl / "cloudflare-origin.pem" / "cloudflare-origin.pem").write_text("OLD\n")
    (etc_ssl / "cloudflare-origin.key" / "cloudflare-origin.key").write_text("OLD\n")


def _older_files(etc_ssl):
    """Cloudflare mode before: real files, to be replaced."""
    (etc_ssl / "cloudflare-origin.pem").write_text("OLD\n")
    (etc_ssl / "cloudflare-origin.key").write_text("OLD\n")


@pytest.mark.parametrize("prepare", [
    pytest.param(_nothing, id="direct-to-cloudflare"),
    pytest.param(_docker_directories, id="direct-tls-to-cloudflare"),
    pytest.param(_directories_holding_a_misplaced_copy, id="after-a-failed-switch"),
    pytest.param(_older_files, id="cloudflare-to-cloudflare"),
])
def test_switching_to_cloudflare_mode_installs_certificate_files(tmp_path, prepare):
    etc_ssl = _run_cf_cert_step(tmp_path, prepare)
    cert, key = etc_ssl / "cloudflare-origin.pem", etc_ssl / "cloudflare-origin.key"
    assert cert.is_file() and key.is_file()
    assert cert.read_text() == "NEW CERT\n" and key.read_text() == "NEW KEY\n"
    assert os.stat(key).st_mode & 0o777 == 0o600
    assert os.stat(cert).st_mode & 0o777 == 0o644


def test_the_old_certificate_step_would_have_failed_this_way(tmp_path):
    """Guards the guard: without the clean-up, files land inside directories."""
    etc_ssl = tmp_path / "etc-ssl"
    etc_ssl.mkdir()
    _docker_directories(etc_ssl)
    src = tmp_path / "cloudflare-origin.pem"
    src.write_text("NEW CERT\n")
    subprocess.run(["install", "-m", "644", str(src), str(etc_ssl / "cloudflare-origin.pem")],
                   check=True)
    assert (etc_ssl / "cloudflare-origin.pem").is_dir()


def test_cloudflare_mode_self_check_does_not_expect_a_local_request_to_pass(monkeypatch):
    """The web server refuses this host in Cloudflare mode; that is healthy."""
    from lib import apply as apply_mod

    seen: list[str] = []
    monkeypatch.setattr(apply_mod, "_probe", lambda cmd: seen.append(cmd) or True)
    results = apply_mod.self_check(_params("B"), dashboard_url="https://127.0.0.1:8443/v3")
    labels = [label for label, _, _ in results]
    assert "Web server up, open to Cloudflare only" in labels
    web = next(c for c in seen if "https://127.0.0.1:8443" in c)
    assert "403" in web
    dash = next(c for c in seen if ":3000/v3/login" in c)
    assert "docker inspect" in dash and "403" not in dash


def test_web_server_is_recreated_after_the_containers_start():
    for mode in ("B", "C"):
        for upgrade in (False, True):
            names = [s.name for s in build_plan(_params(mode), Path("/tmp/staging"), upgrade=upgrade)]
            assert names.index("nginx-refresh") > names.index("compose-up"), (mode, upgrade)
    assert "nginx-refresh" not in [s.name for s in _plan("A", upgrade=False)]


def test_web_server_refresh_recreates_the_container_and_checks_it():
    step = next(s for s in _plan("B", upgrade=False) if s.name == "nginx-refresh")
    assert "--force-recreate --no-deps nginx" in step.sh
    assert step.sh.rstrip().endswith("docker exec nginx nginx -t")


def _installer_banner(tmp_path, existing_mode: str, args: list[str]) -> str:
    """Run install.sh far enough to print its pre-confirmation warnings."""
    inst = tmp_path / "inst"
    inst.mkdir()
    (inst / ".env").write_text(f"# Archie\n# Mode: {existing_mode}   Generated for server x\n")
    script = Path(__file__).resolve().parents[1] / "install.sh"
    done = subprocess.run(
        ["bash", str(script), f"--install-dir={inst}", "--apply", *args],
        input="n\n", capture_output=True, text=True, timeout=60)
    return done.stdout + done.stderr


def test_installer_warns_before_confirmation_that_a_mode_change_removes_users(tmp_path):
    out = _installer_banner(tmp_path, "C", ["--mode=A", "--server-ip=203.0.113.9", "--insecure-ip"])
    assert "CHANGE OF MODE" in out and "mode C" in out and "mode A" in out
    assert "NEW INSTALL, not an upgrade" in out
    assert "Every existing user is removed" in out
    assert out.index("Every existing user is removed") < out.index("aborted")


def test_installer_warns_before_confirmation_on_a_same_mode_reinstall(tmp_path):
    out = _installer_banner(tmp_path, "A", ["--mode=A", "--server-ip=203.0.113.9", "--insecure-ip"])
    assert "NEW INSTALL over an existing one" in out and "CHANGE OF MODE" not in out
    assert "Every existing user is removed" in out


def test_installer_upgrade_banner_promises_nothing_is_removed(tmp_path):
    out = _installer_banner(tmp_path, "A", ["--mode=A", "--server-ip=203.0.113.9",
                                            "--insecure-ip", "--upgrade"])
    assert "keys, users and settings are backed up and kept" in out
    assert "removed" not in out


def test_api_is_restarted_after_its_program_files_are_replaced():
    for mode in ("A", "B", "C"):
        for upgrade in (False, True):
            steps = build_plan(_params(mode), Path("/tmp/staging"), upgrade=upgrade)
            names = [s.name for s in steps]
            assert names.index("api-refresh") == names.index("compose-up") + 1, (mode, upgrade)
            step = steps[names.index("api-refresh")]
            assert "restart vpn-api-v3" in step.sh
            assert "{{.State.Running}}" in step.sh
            assert not step.allow_fail


def test_api_restart_is_not_needed_with_prebuilt_images():
    p = _params("A")
    p.prebuilt = True
    names = [s.name for s in build_plan(p, Path("/tmp/staging"), upgrade=True)]
    assert "api-refresh" not in names


# ── an upgrade corrects the web server configuration of older versions ──

def _old_conf(new: str) -> str:
    """What 0.1.14 wrote: profile links to the API, the host not passed on, the
    WebSocket routes without the server's name."""
    new = new.replace(' proxy_set_header Host $host; proxy_read_timeout 86400s; }', ' }')
    lines = [l for l in new.split("\n") if "proxy_set_header Host" not in l and "Pass the visitor" not in l]
    return "\n".join(lines).replace(
        "location /v3/api/sub/ { proxy_pass http://archie_dashboard; }",
        "location /v3/api/sub/ { proxy_pass http://archie_api; }",
    ).replace(
        "location /v3/api/sub/ { auth_basic off; proxy_pass http://archie_dashboard; }",
        "location /v3/api/sub/ { auth_basic off; proxy_pass http://archie_api; }",
    )


def _no_comments(text: str) -> list[str]:
    return [l for l in text.split("\n") if not l.strip().startswith("#")]


def test_nginx_repair_turns_an_old_configuration_into_the_current_one():
    from lib.gen_nginx import build_archie_conf
    from lib.repair_nginx import repair
    for mode in ("B", "C"):
        for basic_auth in (False, True):
            p = _params(mode)
            p.dashboard_basic_auth = basic_auth
            new = build_archie_conf(p)
            old = _old_conf(new)
            assert "archie_api; }" in old.split("/v3/api/sub/")[1].split("\n")[0]
            assert "proxy_set_header Host" not in old
            assert old.count('proxy_set_header Connection "upgrade"; }') == 3
            fixed = repair(old)
            assert fixed.count("proxy_set_header Host $host; proxy_read_timeout 86400s; }") == 3
            # What 0.1.15 wrote (the first two faults corrected, not the third) is corrected too.
            v15 = new.replace(' proxy_set_header Host $host; proxy_read_timeout 86400s; }', ' }')
            assert repair(v15) == new
            assert _no_comments(fixed) == _no_comments(new), (mode, basic_auth)
            assert repair(fixed) == fixed          # running it again changes nothing
            assert repair(new) == new              # a current file is left alone


def test_upgrade_plan_repairs_the_kept_nginx_configuration():
    plan = _plan("B")
    names = [s.name for s in plan]
    assert "nginx-repair" in names
    assert names.index("seed-missing") < names.index("nginx-repair") < names.index("compose-up")
    sh = next(s for s in plan if s.name == "nginx-repair").sh
    assert "repair_nginx.py" in sh and "nginx/conf.d/archie.conf" in sh and "nginx -t" in sh
    fresh = [s.name for s in _plan("B", upgrade=False)]
    assert "nginx-repair" not in fresh
