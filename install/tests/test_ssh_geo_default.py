"""A new install limits SSH to the country it is installed from."""
from __future__ import annotations

import importlib.util
import ipaddress
import json
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "ssh-geo-allow.py"


def _varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def _bytes_field(number: int, payload: bytes) -> bytes:
    return _varint(number << 3 | 2) + _varint(len(payload)) + payload


def _geoip(groups: dict[str, list[str]]) -> bytes:
    """A country database in the format the host reads (code → ranges)."""
    out = b""
    for code, ranges in groups.items():
        entry = _bytes_field(1, code.encode())
        for text in ranges:
            net = ipaddress.ip_network(text)
            cidr = _bytes_field(1, net.network_address.packed) + _varint(2 << 3) + _varint(net.prefixlen)
            entry += _bytes_field(2, cidr)
        out += _bytes_field(1, entry)
    return out


@pytest.fixture
def geo(tmp_path, monkeypatch):
    dat = tmp_path / "geoip.dat"
    dat.write_bytes(_geoip({
        "US": ["8.0.0.0/8", "2600::/12"],
        "BR": ["200.0.0.0/8"],
        # Groups that are not countries must never be picked.
        "CLOUDFLARE": ["8.8.8.0/24"],
        "PRIVATE": ["10.0.0.0/8"],
    }))
    monkeypatch.setenv("SSH_GEO_CONF", str(tmp_path / "ssh-geo-allow.json"))
    monkeypatch.setenv("SSH_GEO_DAT", str(dat))
    monkeypatch.setenv("SSH_GEO_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.delenv("ARCHIE_ADMIN_IP", raising=False)
    monkeypatch.delenv("SSH_CONNECTION", raising=False)
    (tmp_path / "state").mkdir()
    (tmp_path / "ssh-geo-allow.json").write_text(
        json.dumps({"enabled": False, "countries": [], "always_allow": ["198.51.100.10"]}))
    spec = importlib.util.spec_from_file_location("ssh_geo_allow", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.applied = []
    monkeypatch.setattr(mod, "enforce", lambda conf: mod.applied.append(dict(conf)))
    mod.tmp = tmp_path
    return mod


def _conf(mod):
    return json.loads((mod.tmp / "ssh-geo-allow.json").read_text())


def test_country_is_found_and_groups_are_not_countries(geo):
    dat = str(geo.tmp / "geoip.dat")
    assert geo.country_of(dat, "200.1.2.3") == "BR"
    assert geo.country_of(dat, "8.8.8.8") == "US"         # not "CLOUDFLARE"
    assert geo.country_of(dat, "2600::1") == "US"
    assert geo.country_of(dat, "10.1.2.3") is None        # private
    assert geo.country_of(dat, "93.184.216.34") is None   # not in the database


def test_new_install_limits_ssh_to_the_installing_country(geo):
    geo.first_run("200.1.2.3")
    conf = _conf(geo)
    assert conf["enabled"] is True and conf["countries"] == ["BR"]
    assert conf["always_allow"] == ["198.51.100.10"]      # the server's own address stays
    assert geo.applied and geo.applied[0]["countries"] == ["BR"]


def test_ssh_stays_open_when_the_country_cannot_be_told(geo):
    geo.first_run("10.1.2.3")
    assert _conf(geo)["enabled"] is False
    assert geo.applied == []


def test_an_existing_choice_is_never_replaced(geo):
    (geo.tmp / "state" / "ssh_geo.json").write_text(json.dumps({"enabled": False, "countries": []}))
    geo.first_run("200.1.2.3")
    assert _conf(geo)["enabled"] is False
    (geo.tmp / "state" / "ssh_geo.json").unlink()
    (geo.tmp / "ssh-geo-allow.json").write_text(json.dumps({"enabled": True, "countries": ["US"]}))
    geo.first_run("200.1.2.3")
    assert _conf(geo)["countries"] == ["US"]


def test_installing_address_comes_from_the_installer_or_the_session(geo, monkeypatch):
    monkeypatch.setenv("SSH_CONNECTION", "200.1.2.3 50000 198.51.100.10 22")
    assert geo.installing_address() == "200.1.2.3"
    monkeypatch.setenv("ARCHIE_ADMIN_IP", "8.1.1.1")
    assert geo.installing_address() == "8.1.1.1"
    # A private address (a tunnel) says nothing about the country.
    monkeypatch.setenv("ARCHIE_ADMIN_IP", "127.0.0.1")
    monkeypatch.setenv("SSH_CONNECTION", "10.0.0.5 50000 10.0.0.1 22")
    monkeypatch.setattr(geo.subprocess, "run", lambda *a, **k: (_ for _ in ()).throw(OSError()))
    assert geo.installing_address() is None
