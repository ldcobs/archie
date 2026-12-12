#!/usr/bin/env python3
"""Let only Cloudflare reach the web port (host-side, Cloudflare installs).

On an install that sits behind Cloudflare, every visitor reaches the dashboard
and the web VPN routes through Cloudflare. The web port on the server itself
(TCP 8443) therefore only has to answer Cloudflare. Left open, anyone who
learns the server's address can talk to it directly, around Cloudflare.

Only NEW connections to TCP 8443 are filtered. The other VPN ports are never
touched. Connections from the server itself, from its containers and from
private networks are always allowed.

The rules live in their own nftables table (`inet archie_webcf`), separate from
UFW, fail2ban and the SSH country filter. They sit before Docker's port
forwarding, which UFW rules do not reach:

    web-cloudflare-only.py apply     load the table
    web-cloudflare-only.py off       remove the table (web port open to everyone)
    web-cloudflare-only.py status    show whether it is loaded and the drop counters
    web-cloudflare-only.py check IP  say whether an address would be allowed
    web-cloudflare-only.py refresh   fetch Cloudflare's current address list
    web-cloudflare-only.py sync      apply the dashboard's choice if it changed (cron)

Host configuration: __ARCHIE_DATA__/web-cloudflare-only.json
    {"enabled": true, "always_allow": ["203.0.113.7"]}

The dashboard (Security page) writes its choice to web_cf_only.json in the
state directory; when that file exists its `enabled` wins over the host
configuration. `always_allow` is host-only. After every apply the result is
written to web_cf_only_status.json so the dashboard can show whether the host
has caught up.

Recovery if the dashboard stops answering: log in over SSH and run `off`.
"""
import ipaddress
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request

CONF = os.environ.get("WEB_CF_CONF", "__ARCHIE_DATA__/web-cloudflare-only.json")
STATE_DIR = os.environ.get("WEB_CF_STATE_DIR", "__ARCHIE_DATA__/vpn-api-v3")
STATE = os.path.join(STATE_DIR, "web_cf_only.json")
STATUS = os.path.join(STATE_DIR, "web_cf_only_status.json")
# Cloudflare's list as last fetched. It is added to the list below, never used
# in its place, so a bad download cannot take a known range away.
FETCHED = os.environ.get("WEB_CF_RANGES", "__ARCHIE_DATA__/geo/cloudflare-ips.json")
MARKER = os.environ.get("WEB_CF_MARKER", "/run/archie-webcf.applied")
TABLE = "archie_webcf"
PORT = 8443
REFRESH_AFTER = 7 * 24 * 3600
SOURCES = ("https://www.cloudflare.com/ips-v4", "https://www.cloudflare.com/ips-v6")

# Cloudflare's published address ranges (https://www.cloudflare.com/ips/).
CLOUDFLARE = [
    "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22",
    "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
    "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
    "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
    "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32",
    "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
]
# Local and private sources are never filtered (loopback, containers, tunnels).
BUILTIN_ALLOW = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
                 "::1/128", "fe80::/10", "fc00::/7"]


def valid_ranges(lines):
    """The public networks in `lines`, or [] when the list cannot be trusted.

    A fetched list is only used whole: one bad line, a private or very wide
    range, or an unlikely number of ranges rejects all of it.
    """
    nets = []
    for line in lines:
        text = str(line).strip()
        if not text:
            continue
        try:
            net = ipaddress.ip_network(text)
        except ValueError:
            return []
        widest = 12 if net.version == 4 else 24
        if net.prefixlen < widest or not net.is_global:
            return []
        nets.append(net)
    return nets if 5 <= len(nets) <= 200 else []


def fetched_ranges():
    try:
        return valid_ranges(json.load(open(FETCHED)).get("ranges") or [])
    except (OSError, ValueError, AttributeError):
        return []


def refresh():
    """Fetch Cloudflare's list; keep the old file when anything looks wrong."""
    lines = []
    try:
        for url in SOURCES:
            # The default client name of the standard library is refused there.
            req = urllib.request.Request(url, headers={"User-Agent": "archie-web-port-rule"})
            with urllib.request.urlopen(req, timeout=10) as resp:
                lines += resp.read(20000).decode("ascii", "replace").split()
    except OSError as exc:
        raise SystemExit(f"Cloudflare's address list could not be fetched ({exc}) — kept the previous one")
    nets = valid_ranges(lines)
    if not nets or not any(n.version == 4 for n in nets):
        raise SystemExit("Cloudflare's address list could not be read — kept the previous one")
    os.makedirs(os.path.dirname(FETCHED), exist_ok=True)
    tmp = FETCHED + ".tmp"
    json.dump({"fetched_at": int(time.time()), "ranges": [str(n) for n in nets]}, open(tmp, "w"))
    os.replace(tmp, FETCHED)
    return len(nets)


def build_sets(conf):
    nets = [ipaddress.ip_network(item) for item in CLOUDFLARE] + fetched_ranges()
    for item in BUILTIN_ALLOW + list(conf.get("always_allow") or []):
        nets.append(ipaddress.ip_network(item, strict=False))
    v4 = list(ipaddress.collapse_addresses(n for n in nets if n.version == 4))
    v6 = list(ipaddress.collapse_addresses(n for n in nets if n.version == 6))
    return v4, v6


def ruleset(v4, v6):
    def elements(nets):
        return ",\n      ".join(str(n) for n in nets)
    # Priority -150 runs before Docker's port forwarding (-100), so the port
    # seen here is still the public one.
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
  chain prerouting {{
    type filter hook prerouting priority -150; policy accept;
    iifname "lo" accept
    tcp dport {PORT} ct state new ip saddr != @allow4 counter drop
    tcp dport {PORT} ct state new ip6 saddr != @allow6 counter drop
  }}
}}
"""


def apply(conf):
    v4, v6 = build_sets(conf)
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
    print(f"loaded: ipv4_ranges={len(v4)} ipv6_ranges={len(v6)}")


def load_conf():
    """Host configuration, overridden by the dashboard's choice when present."""
    conf = {}
    if os.path.exists(CONF):
        try:
            conf = json.load(open(CONF))
        except (ValueError, OSError):
            conf = {}
    conf["enabled"] = conf.get("enabled") is True
    if os.path.exists(STATE):
        try:
            conf["enabled"] = json.load(open(STATE)).get("enabled") is True
        except (ValueError, OSError, AttributeError):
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
            print("off — the web port answers everyone")
        write_status(conf)
    except SystemExit as exc:
        # Keep whatever rules were loaded before; say why the new choice failed.
        write_status(conf, str(exc))
        raise


def _age(path):
    return time.time() - os.path.getmtime(path) if os.path.exists(path) else None


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    if cmd == "off":
        remove_table()
        print("removed — the web port answers everyone")
        return
    if cmd == "status":
        out = subprocess.run(["nft", "list", "chain", "inet", TABLE, "prerouting"],
                             capture_output=True, text=True)
        print(out.stdout.strip() if out.returncode == 0 else "not loaded")
        return
    if cmd == "refresh":
        print(f"saved {refresh()} ranges")
        return
    conf = load_conf()
    if cmd == "sync":
        # While the rule is on, look for a new Cloudflare list once a week. A
        # failed fetch is not an error: the ranges above are still in place.
        age = _age(FETCHED)
        if conf.get("enabled") and (age is None or age > REFRESH_AFTER):
            try:
                refresh()
            except (SystemExit, OSError, ValueError):
                # Do not ask again on every run: mark the attempt.
                try:
                    os.makedirs(os.path.dirname(FETCHED), exist_ok=True)
                    if os.path.exists(FETCHED):
                        os.utime(FETCHED)
                    else:
                        json.dump({"fetched_at": 0, "ranges": []}, open(FETCHED, "w"))
                except OSError:
                    pass
        # Cheap no-op unless the choice or the address list changed.
        stamp = int(os.path.getmtime(FETCHED)) if os.path.exists(FETCHED) else 0
        wanted = json.dumps([conf.get("enabled"), stamp])
        if os.path.exists(MARKER) and open(MARKER).read() == wanted and os.path.exists(STATUS):
            return
        try:
            enforce(conf)
        finally:
            # Also on failure: the reason is in the status file for the dashboard;
            # do not retry (and log) the same failing choice on every run.
            open(MARKER, "w").write(wanted)
        return
    if cmd == "check":
        v4, v6 = build_sets(conf)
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
