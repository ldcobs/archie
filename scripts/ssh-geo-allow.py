#!/usr/bin/env python3
"""Allow NEW SSH connections only from chosen countries (host-side, optional).

Only TCP port 22 is filtered. VPN ports are never touched, so VPN users in any
country keep working. Country ranges come from the Xray geoip.dat that is
already on the host and refreshed by the weekly geodata job — nothing is
downloaded here.

The rules live in their own nftables table (`inet archie_sshgeo`), separate
from UFW and fail2ban:

    ssh-geo-allow.py apply     build the sets from geoip.dat and load the table
    ssh-geo-allow.py off       remove the table (SSH open to all countries again)
    ssh-geo-allow.py status    show whether it is loaded and the drop counters
    ssh-geo-allow.py check IP  say whether an address would be allowed
    ssh-geo-allow.py sync      apply the dashboard's choice if it changed (cron)
    ssh-geo-allow.py first-run [IP]  new install: allow only the country the
                                     install is run from (IP, or found by itself)

Host configuration: __ARCHIE_DATA__/ssh-geo-allow.json
    {"countries": ["US", "CA"], "always_allow": ["203.0.113.7", "2001:db8::/32"]}

The dashboard (Security page) writes its choice to ssh_geo.json in the state
directory; when that file exists its `enabled` and `countries` win over the
host configuration. `always_allow` is host-only and is never set from the
dashboard. After every apply the result is written to ssh_geo_status.json so
the dashboard can show whether the host has caught up.

Recovery if locked out: connect to the VPN first (SSH from the host's own
address is always allowed), or use the provider console and run `off`.
"""
import ipaddress
import json
import os
import subprocess
import sys
import tempfile

CONF = os.environ.get("SSH_GEO_CONF", "__ARCHIE_DATA__/ssh-geo-allow.json")
# Country ranges. A fresh install's Xray geodata lists only a handful of
# countries, so the installer fetches a full country database into geo/; when
# that file exists it is used, otherwise the Xray one.
_OWN_GEOIP = "__ARCHIE_DATA__/geo/geoip.dat"
GEOIP = os.environ.get("SSH_GEO_DAT") or (
    _OWN_GEOIP if os.path.exists(_OWN_GEOIP) else "/usr/local/share/xray/geoip.dat")
STATE_DIR = os.environ.get("SSH_GEO_STATE_DIR", "__ARCHIE_DATA__/vpn-api-v3")
STATE = os.path.join(STATE_DIR, "ssh_geo.json")
STATUS = os.path.join(STATE_DIR, "ssh_geo_status.json")
TABLE = "archie_sshgeo"
# Local and private sources are never filtered (loopback, containers, tunnels).
BUILTIN_ALLOW = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
                 "::1/128", "fe80::/10", "fc00::/7"]


def _varint(buf, pos):
    result = shift = 0
    while True:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if not b & 0x80:
            return result, pos
        shift += 7


def _fields(buf):
    """Yield (field_number, wire_type, value) for one protobuf message."""
    pos, end = 0, len(buf)
    while pos < end:
        key, pos = _varint(buf, pos)
        field, wire = key >> 3, key & 7
        if wire == 0:
            value, pos = _varint(buf, pos)
        elif wire == 2:
            length, pos = _varint(buf, pos)
            value = buf[pos:pos + length]
            pos += length
        elif wire == 1:
            value = buf[pos:pos + 8]
            pos += 8
        elif wire == 5:
            value = buf[pos:pos + 4]
            pos += 4
        else:
            raise ValueError(f"unsupported wire type {wire}")
        yield field, wire, value


def country_networks(path, countries):
    """Return ({code: [networks]}) for the requested country codes."""
    wanted = {c.upper() for c in countries}
    found = {c: [] for c in wanted}
    data = memoryview(open(path, "rb").read())
    for field, wire, entry in _fields(data):
        if field != 1 or wire != 2:
            continue
        code, cidrs = None, []
        for f, w, v in _fields(entry):
            if f == 1 and w == 2:
                code = bytes(v).decode("ascii", "replace").upper()
                if code not in wanted:
                    break
            elif f == 2 and w == 2:
                cidrs.append(v)
        if code not in wanted:
            continue
        for raw in cidrs:
            ip = prefix = None
            for f, w, v in _fields(raw):
                if f == 1 and w == 2:
                    ip = bytes(v)
                elif f == 2 and w == 0:
                    prefix = v
            if ip is None or len(ip) not in (4, 16):
                continue
            found[code].append(ipaddress.ip_network((ip, prefix or 0), strict=False))
    return found


def country_of(path, address):
    """The two-letter country whose ranges hold `address`, or None.

    The database also lists groups that are not countries (company networks,
    private ranges); only two-letter codes count. The narrowest range wins.
    """
    addr = ipaddress.ip_address(address)
    if not addr.is_global:
        return None
    packed, best = addr.packed, (None, -1)
    data = memoryview(open(path, "rb").read())
    for field, wire, entry in _fields(data):
        if field != 1 or wire != 2:
            continue
        code = None
        for f, w, v in _fields(entry):
            if f == 1 and w == 2:
                code = bytes(v).decode("ascii", "replace").upper()
                if len(code) != 2 or not code.isalpha():
                    break
            elif f == 2 and w == 2 and code:
                ip = prefix = None
                for cf, cw, cv in _fields(v):
                    if cf == 1 and cw == 2:
                        ip = bytes(cv)
                    elif cf == 2 and cw == 0:
                        prefix = cv
                if ip is None or len(ip) != len(packed) or (prefix or 0) <= best[1]:
                    continue
                if addr in ipaddress.ip_network((ip, prefix or 0), strict=False):
                    best = (code, prefix or 0)
    return best[0]


def installing_address():
    """Where the person installing connects from, or None when it is not clear.

    Tried in order: the address handed over by the installer, the SSH session
    this runs in, and the open SSH connections to this server when they all
    come from one address.
    """
    def usable(text):
        try:
            addr = ipaddress.ip_address(text.strip().strip("[]"))
        except ValueError:
            return None
        return str(addr) if addr.is_global else None

    for text in (os.environ.get("ARCHIE_ADMIN_IP", ""),
                 os.environ.get("SSH_CONNECTION", "").split(" ")[0]):
        if usable(text):
            return usable(text)
    try:
        out = subprocess.run(["ss", "-tnH", "state", "established", "( sport = :22 )"],
                             capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    peers = set()
    for line in out.splitlines():
        fields = line.split()
        if fields:
            peers.add(usable(fields[-1].rsplit(":", 1)[0]))
    peers.discard(None)
    return peers.pop() if len(peers) == 1 else None


def first_run(address=None):
    """New install: limit SSH to the country the install is being run from.

    Does nothing when a choice already exists, or when the country cannot be
    told (private address, no country database): SSH then stays open and the
    operator decides on the Security page.
    """
    if os.path.exists(STATE):
        print("a choice was already saved in the dashboard — left as it is")
        return
    conf = json.load(open(CONF)) if os.path.exists(CONF) else {}
    if conf.get("enabled") or conf.get("countries"):
        print("already configured on this server — left as it is")
        return
    address = address or installing_address()
    try:
        code = country_of(GEOIP, address) if address and os.path.exists(GEOIP) else None
    except (ValueError, OSError, IndexError):
        code = None
    if not code:
        print("country of the installing address not known — SSH stays open to all countries")
        return
    conf.update({"enabled": True, "countries": [code]})
    tmp = CONF + ".tmp"
    json.dump(conf, open(tmp, "w"))
    os.replace(tmp, CONF)
    enforce(conf)
    print(f"SSH is limited to {code}; change it on the Security page of the dashboard")


def build_sets(conf):
    countries = conf.get("countries") or []
    if not countries:
        raise SystemExit("no countries configured — refusing to build an empty allow list")
    per_country = country_networks(GEOIP, countries)
    missing = [c for c, nets in per_country.items() if not nets]
    if missing:
        raise SystemExit(f"no ranges found in geoip.dat for: {', '.join(sorted(missing))}")
    nets = [n for group in per_country.values() for n in group]
    for item in BUILTIN_ALLOW + list(conf.get("always_allow") or []):
        nets.append(ipaddress.ip_network(item, strict=False))
    v4 = list(ipaddress.collapse_addresses(n for n in nets if n.version == 4))
    v6 = list(ipaddress.collapse_addresses(n for n in nets if n.version == 6))
    return v4, v6, {c: len(n) for c, n in per_country.items()}


def ruleset(v4, v6):
    def elements(nets):
        return ",\n      ".join(str(n) for n in nets)
    return f"""add table inet {TABLE}
delete table inet {TABLE}
table inet {TABLE} {{
  set allow4 {{
    type ipv4_addr
    flags interval
    elements = {{
      {elements(v4)}
    }}
  }}
  set allow6 {{
    type ipv6_addr
    flags interval
    elements = {{
      {elements(v6)}
    }}
  }}
  chain input {{
    type filter hook input priority -10; policy accept;
    iifname "lo" accept
    tcp dport 22 ct state new ip saddr != @allow4 counter drop
    tcp dport 22 ct state new ip6 saddr != @allow6 counter drop
  }}
}}
"""


def apply(conf):
    v4, v6, counts = build_sets(conf)
    with tempfile.NamedTemporaryFile("w", suffix=".nft", delete=False) as fh:
        fh.write(ruleset(v4, v6))
        path = fh.name
    try:
        check = subprocess.run(["nft", "-c", "-f", path], capture_output=True, text=True)
        if check.returncode != 0:
            raise SystemExit(f"nft rejected the ruleset, nothing changed: {check.stderr.strip()[:300]}")
        subprocess.run(["nft", "-f", path], check=True)
    finally:
        os.unlink(path)
    print(f"loaded: countries={counts} ipv4_ranges={len(v4)} ipv6_ranges={len(v6)}")


def load_conf():
    """Host configuration, overridden by the dashboard's choice when present."""
    conf = json.load(open(CONF)) if os.path.exists(CONF) else {}
    conf.setdefault("enabled", True)
    if os.path.exists(STATE):
        try:
            state = json.load(open(STATE))
            conf["enabled"] = state.get("enabled") is True
            conf["countries"] = [str(c).upper() for c in state.get("countries") or []
                                 if len(str(c)) == 2 and str(c).isalpha()]
        except (ValueError, OSError):
            pass  # unreadable choice: keep the host configuration
    return conf


def remove_table():
    subprocess.run(["nft", "delete", "table", "inet", TABLE], capture_output=True)


def write_status(conf, error=""):
    if not os.path.isdir(STATE_DIR):
        return
    from datetime import datetime, timezone
    status = {
        "enabled": bool(conf.get("enabled")),
        "countries": sorted(conf.get("countries") or []),
        # Millisecond ISO form, the same shape the dashboard writes.
        "applied_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z",
    }
    if error:
        status["error"] = error[:300]
    tmp = STATUS + ".tmp"
    json.dump(status, open(tmp, "w"))
    os.replace(tmp, STATUS)


def enforce(conf):
    """Bring the firewall in line with conf and report the outcome."""
    try:
        if conf.get("enabled"):
            apply(conf)
        else:
            remove_table()
            print("filter is off — SSH is open to all countries")
        write_status(conf)
    except SystemExit as exc:
        # Keep whatever rules were loaded before; say why the new choice failed.
        write_status(conf, str(exc))
        raise


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    if cmd == "off":
        remove_table()
        print("removed — SSH is open to all countries")
        return
    if cmd == "status":
        out = subprocess.run(["nft", "list", "chain", "inet", TABLE, "input"], capture_output=True, text=True)
        print(out.stdout.strip() if out.returncode == 0 else "not loaded")
        return
    if cmd == "first-run":
        first_run(sys.argv[2] if len(sys.argv) > 2 else None)
        return
    conf = load_conf()
    if cmd == "sync":
        # Cheap no-op unless the dashboard's choice changed since the last apply.
        # The geodata file's age is part of the key, so a refreshed (or newly
        # installed) country database is picked up without a new choice.
        geo_stamp = int(os.path.getmtime(GEOIP)) if os.path.exists(GEOIP) else 0
        wanted = json.dumps([conf.get("enabled"), sorted(conf.get("countries") or []), geo_stamp])
        marker = "/run/archie-sshgeo.applied"
        if os.path.exists(marker) and open(marker).read() == wanted and os.path.exists(STATUS):
            return
        try:
            enforce(conf)
        finally:
            # Also on failure: the reason is in the status file for the dashboard;
            # do not retry (and log) the same failing choice on every run.
            open(marker, "w").write(wanted)
        return
    if cmd == "check":
        v4, v6, _ = build_sets(conf)
        addr = ipaddress.ip_address(sys.argv[2])
        allowed = any(addr in n for n in (v4 if addr.version == 4 else v6))
        print(f"{addr}: {'allowed' if allowed else 'BLOCKED'}")
        return
    if cmd == "apply":
        enforce(conf)
        return
    raise SystemExit(__doc__)


if __name__ == "__main__":
    main()
