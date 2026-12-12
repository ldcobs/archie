"""The host-side rule that keeps the web port for Cloudflare only."""
from __future__ import annotations

import importlib.util
import ipaddress
import json
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "web-cloudflare-only.py"


@pytest.fixture
def rule(tmp_path, monkeypatch):
    monkeypatch.setenv("WEB_CF_CONF", str(tmp_path / "web-cloudflare-only.json"))
    monkeypatch.setenv("WEB_CF_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setenv("WEB_CF_RANGES", str(tmp_path / "geo" / "cloudflare-ips.json"))
    monkeypatch.setenv("WEB_CF_MARKER", str(tmp_path / "applied"))
    (tmp_path / "state").mkdir()
    spec = importlib.util.spec_from_file_location("web_cloudflare_only", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _allowed(mod, address, conf=None):
    v4, v6 = mod.build_sets(conf or {})
    addr = ipaddress.ip_address(address)
    return any(addr in n for n in (v4 if addr.version == 4 else v6))


def test_cloudflare_and_the_server_itself_get_through(rule):
    assert _allowed(rule, "104.21.3.16")          # Cloudflare
    assert _allowed(rule, "2606:4700::1")         # Cloudflare, IPv6
    assert _allowed(rule, "172.20.0.5")           # a container
    assert _allowed(rule, "127.0.0.1")


def test_everyone_else_is_refused(rule):
    assert not _allowed(rule, "198.51.100.7")
    assert not _allowed(rule, "2001:db8::7")
    assert _allowed(rule, "198.51.100.7", {"always_allow": ["198.51.100.7"]})


def test_rules_touch_only_new_connections_to_the_web_port(rule):
    text = rule.ruleset(*rule.build_sets({}))
    assert "hook prerouting priority -150" in text      # before Docker's forwarding
    assert 'iifname "lo" accept' in text
    drops = [line.strip() for line in text.splitlines() if "drop" in line]
    assert len(drops) == 2
    assert all(line.startswith("tcp dport 8443 ct state new") for line in drops)


@pytest.mark.parametrize("lines", [
    ["not-an-address"] + ["104.16.0.0/13"] * 6,          # one bad line spoils the list
    ["0.0.0.0/0"] + ["104.16.0.0/13"] * 6,               # far too wide
    ["10.0.0.0/8"] + ["104.16.0.0/13"] * 6,              # not a public range
    ["104.16.0.0/13", "104.24.0.0/14"],                  # too few to be the real list
])
def test_a_doubtful_address_list_is_not_used(rule, lines):
    assert rule.valid_ranges(lines) == []


def test_a_fetched_list_adds_ranges_and_never_removes_one(rule, tmp_path):
    (tmp_path / "geo").mkdir()
    fetched = ["203.0.112.0/22", "104.16.0.0/13", "103.21.244.0/22", "103.22.200.0/22",
               "103.31.4.0/22"]
    (tmp_path / "geo" / "cloudflare-ips.json").write_text(json.dumps({"ranges": fetched}))
    assert _allowed(rule, "203.0.112.9")                  # newly published range
    assert _allowed(rule, "173.245.48.1")                 # known range missing from the fetch


def test_the_dashboard_choice_wins_over_the_installer_setting(rule, tmp_path):
    (tmp_path / "web-cloudflare-only.json").write_text(json.dumps({"enabled": True}))
    assert rule.load_conf()["enabled"] is True
    (tmp_path / "state" / "web_cf_only.json").write_text(json.dumps({"enabled": False}))
    assert rule.load_conf()["enabled"] is False


def test_off_unless_switched_on(rule):
    assert rule.load_conf()["enabled"] is False
