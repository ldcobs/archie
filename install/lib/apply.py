"""``--apply`` host mutation — turn a generated staging tree into a live install.

Planning (:func:`build_plan`) is a **pure function**: given a ``Params`` and the
staging path, it returns the ordered list of shell steps without touching the
host. That makes the exact command sequence unit-testable on any machine.

Execution (:func:`run_plan`) is the only mutating part. It honours:

- ``dry_run`` — print each step's command, run nothing.
- per-step ``check`` — a probe that, when it exits 0, means the step is already
  satisfied, so it's skipped (idempotent re-runs).
- ``allow_fail`` — a step whose failure is a warning, not an abort.

:func:`self_check` runs the §6 post-install probes and returns a list of
``(label, ok, detail)`` so the caller can print a clean report.

Mode A and Mode C have been validated end-to-end on throwaway hosts. Mode B has
the Cloudflare Origin certificate path wired, but still needs live host
validation with a real proxied Cloudflare DNS record and Origin certificate.
"""

from __future__ import annotations

import os
import shlex
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from .common import Params, err, info, ok, warn


# ─────────────────────────────────────────────────────────────────────────────
# Step model
# ─────────────────────────────────────────────────────────────────────────────


@dataclass
class Step:
    name: str                       # short id, unique within a plan
    desc: str                       # human-readable one-liner
    sh: str                         # command line, run via `bash -c`
    check: str | None = None        # exit 0 → already satisfied, skip
    allow_fail: bool = False        # failure is a warning, not an abort


# ─────────────────────────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────────────────────────


def _pkg_cmds(p: Params) -> tuple[str, str]:
    """Return (update_cmd, install_prefix) for the host's package manager."""
    rhel = p.os_id in ("amzn", "rocky", "almalinux", "fedora", "centos", "rhel")
    if rhel:
        mgr = "dnf" if _have("dnf") else "yum"
        return (f"{mgr} -y makecache", f"{mgr} -y install")
    # A new server often runs its own system update right after first boot and
    # holds the package lock for a few minutes. Wait for it instead of failing.
    wait = "-o DPkg::Lock::Timeout=600"
    return (f"apt-get update -y {wait}",
            f"DEBIAN_FRONTEND=noninteractive apt-get install -y {wait}")


def _have(binary: str) -> bool:
    return subprocess.run(
        ["bash", "-c", f"command -v {shlex.quote(binary)} >/dev/null 2>&1"]
    ).returncode == 0


def _base_packages(p: Params) -> list[str]:
    pkgs = ["curl", "ca-certificates", "jq", "openssl", "rsync", "iproute2",
            "wireguard-tools"]
    if not p.no_firewall:
        pkgs.append("ufw")
    if not p.no_fail2ban:
        pkgs.append("fail2ban")
    return pkgs


# ─────────────────────────────────────────────────────────────────────────────
# Plan
# ─────────────────────────────────────────────────────────────────────────────


# Steps an upgrade must never run: they replace the live protocol configuration
# (it holds the server keys and every user) and the certificates beside it, or
# set a first-install default over the operator's own choice.
_UPGRADE_SKIP = frozenset({
    "xray-config", "hysteria-config", "hysteria-cert", "wg-config",
    "cf-cert-validate", "cf-origin-cert", "le-issue", "ssh-geo-default",
    "setup-code",
})

# Paths under the install dir that belong to the running system, not to the
# release. An upgrade keeps them; rsync never deletes what it excludes.
_UPGRADE_KEEP = (
    ".env", "ssh-geo-allow.json", "web-cloudflare-only.json", "nginx/", "data/", "state/",
    "vpn-api-v3/*.json", "vpn-dashboard-v3/.env.production",
    "vpn-dashboard-v3/data/",
)
# Of those, the ones the release also generates: copied only where missing, so
# an install made by an older version still receives files added since.
_UPGRADE_SEED = (".env", "ssh-geo-allow.json", "web-cloudflare-only.json", "nginx/",
                 "vpn-dashboard-v3/.env.production")


def _upgrade_backup_step(p: Params) -> Step:
    """Archive everything an upgrade could affect, readable by root only."""
    inst = p.install_dir
    dest = "/var/backups/archie"
    paths = (
        "/usr/local/etc/xray/config.json /etc/hysteria /etc/wireguard "
        f"{inst}/.env {inst}/ssh-geo-allow.json {inst}/web-cloudflare-only.json {inst}/nginx {inst}/state "
        f"{inst}/data/certbot/conf /etc/ssl/cloudflare-origin.pem /etc/ssl/cloudflare-origin.key "
        f"{inst}/vpn-dashboard-v3/.env.production {inst}/vpn-dashboard-v3/data"
    )
    return Step(
        "upgrade-backup", f"back up keys, users and settings to {dest}",
        f"umask 077 && mkdir -p {dest} && "
        f"B={dest}/pre-upgrade-$(date -u +%Y%m%dT%H%M%SZ).tgz && "
        f"tar -czf \"$B\" --ignore-failed-read {paths} "
        f"$(ls {inst}/vpn-api-v3/*.json 2>/dev/null) 2>/dev/null; "
        f"test -s \"$B\" && tar -tzf \"$B\" | grep -q xray/config.json && "
        f"echo \"backup: $B\"",
    )


def _upgrade_sync_steps(p: Params, staging: str) -> list[Step]:
    inst = p.install_dir
    keep = " ".join(f"--exclude '{k}'" for k in _UPGRADE_KEEP)
    seed = " ".join(f"{staging}/./{k.rstrip('/')}" for k in _UPGRADE_SEED)
    return [
        Step(
            "sync-stack", "replace the program files (keys, users and settings kept)",
            f"rsync -a --delete-after --exclude host/ --exclude manifest.json "
            f"--exclude .install --exclude install/ --exclude geo/ {keep} "
            f"{staging}/ {inst}/",
        ),
        Step(
            "seed-missing", "add settings files this install does not have yet",
            f"rsync -a --relative --ignore-existing --ignore-missing-args {seed} {inst}/ && "
            f"python3 {Path(__file__).resolve().parent / 'merge_env.py'} "
            f"{staging}/.env {inst}/.env",
        ),
        # The kept nginx configuration may come from a version that wrote two
        # faulty lines. Correct them, then have a running nginx read the file.
        Step(
            "nginx-repair", "correct the web server configuration of older versions",
            f"python3 {Path(__file__).resolve().parent / 'repair_nginx.py'} "
            f"{inst}/nginx/conf.d/archie.conf && "
            "{ docker exec nginx sh -c 'nginx -t && nginx -s reload' >/dev/null 2>&1 || true; }",
        ),
    ]


def build_plan(p: Params, staging: Path, *, upgrade: bool = False) -> list[Step]:
    """Ordered, idempotent steps that install Archie from ``staging``.

    Pure: builds command strings only, runs nothing.

    ``upgrade`` replaces the program on a host that already runs Archie and
    leaves its keys, users, certificates and settings alone.
    """
    if upgrade:
        fresh = build_plan(p, staging)
        out: list[Step] = [_upgrade_backup_step(p)]
        for step in fresh:
            if step.name in _UPGRADE_SKIP:
                continue
            if step.name == "sync-stack":
                out.extend(_upgrade_sync_steps(p, str(staging)))
            else:
                out.append(step)
        return out
    s = str(staging)
    host = f"{s}/host"
    inst = p.install_dir
    update_cmd, install = _pkg_cmds(p)
    steps: list[Step] = []

    # ── 1. host packages ──────────────────────────────────────────────────
    steps.append(Step("pkg-update", "refresh package index", update_cmd, allow_fail=True))
    steps.append(Step(
        "pkg-base", "install base packages",
        f"{install} {' '.join(_base_packages(p))}",
    ))
    steps.append(Step(
        "docker", "install Docker engine + compose plugin",
        "curl -fsSL https://get.docker.com | sh",
        check="command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1",
    ))
    steps.append(Step(
        "xray", "install Xray-core (binary + geodata)",
        'bash -c "$(curl -fsSL https://github.com/XTLS/Xray-install/raw/main/install-release.sh)" @ install',
        check="test -x /usr/local/bin/xray",
    ))
    steps.append(Step(
        "hysteria", "install Hysteria 2 binary",
        "curl -fsSL https://get.hy2.sh/ | bash",
        check="test -x /usr/local/bin/hysteria",
    ))

    # ── 2. host files (systemd-managed protocols live outside Docker) ──────
    # The official Xray installer pre-creates /var/log/xray + log files owned by
    # `nobody`. Our unit runs xray as root but with a restricted
    # CapabilityBoundingSet (no CAP_DAC_OVERRIDE), so root can't write files it
    # doesn't own — chown the log tree to root or xray fails to open its logger.
    steps.append(Step(
        "host-dirs", "create host config + log dirs",
        "mkdir -p /usr/local/etc/xray /usr/local/share/xray /etc/hysteria "
        "/etc/wireguard /etc/systemd/system /var/log/xray && "
        "touch /var/log/xray/access.log /var/log/xray/error.log && "
        "chown -R root:root /var/log/xray && chmod 755 /var/log/xray && "
        "chmod 644 /var/log/xray/access.log /var/log/xray/error.log",
    ))
    steps.append(Step(
        "xray-config", "install Xray config",
        f"install -m 644 {host}/xray/config.json /usr/local/etc/xray/config.json",
        check=f"cmp -s {host}/xray/config.json /usr/local/etc/xray/config.json",
    ))
    if p.mode == "A":
        # Mode A self-signs at staging time, so the cert/key already exist
        # in the staging tree and can be installed alongside the config.
        steps.append(Step(
            "hysteria-config", "install Hysteria config + cert",
            f"install -m 600 {host}/hysteria/config.yaml /etc/hysteria/config.yaml && "
            f"install -m 644 {host}/hysteria/cert.pem /etc/hysteria/cert.pem && "
            f"install -m 600 {host}/hysteria/key.pem /etc/hysteria/key.pem",
        ))
    else:
        # Modes B/C have no real cert at staging time — B needs the operator's
        # CF Origin cert, C needs a Let's Encrypt cert issued later in this
        # same plan. Install only the config here; the "hysteria-cert" step
        # below (after the cert exists) copies the real material in.
        steps.append(Step(
            "hysteria-config", "install Hysteria config",
            f"install -m 600 {host}/hysteria/config.yaml /etc/hysteria/config.yaml",
        ))
    steps.append(Step(
        "wg-config", "install WireGuard config",
        f"install -m 600 {host}/wireguard/wg0.conf /etc/wireguard/wg0.conf && "
        f"install -m 600 {host}/wireguard/clients.json /etc/wireguard/clients.json",
    ))
    steps.append(Step(
        "systemd-units", "install systemd units",
        f"install -m 644 {host}/systemd/*.service {host}/systemd/*.timer /etc/systemd/system/ && "
        "systemctl daemon-reload",
    ))

    # ── 3. install dir (the compose stack source) ─────────────────────────
    steps.append(Step("install-dir", "create install dir", f"mkdir -p {inst}"))
    # --delete keeps the install dir in sync with staging, but must NOT wipe the
    # installer's own state/log dir (/opt/archie/.install), the staging tree
    # itself, or install/ — the wizard's own code+UI, which is still the
    # running process serving this very install to the customer's browser.
    # Deleting it out from under itself 404s any subsequent page load even
    # though the API keeps working off already-loaded Python.
    steps.append(Step(
        "sync-stack", "copy compose stack into place",
        f"rsync -a --delete-after --exclude host/ --exclude manifest.json "
        # data/ holds the issued certificates. They belong to the domain, not
        # to this run: deleting them forces a re-issue, which fails while the
        # web server from an earlier install still holds port 80.
        f"--exclude .install --exclude install/ --exclude geo/ --exclude data/ {s}/ {inst}/",
    ))

    # ── 4. mode-specific cert work ────────────────────────────────────────
    # ailab-net must exist before le-issue: certbot runs via `docker compose
    # run --rm`, and the compose file declares the ailab network as external
    # — compose refuses to run any service if a declared external network is
    # missing, even for a one-off `run`. (The network is created again, as a
    # no-op, in §7 below — creation is idempotent via the `check` probe.)
    steps.append(Step(
        "ailab-net", "create the ailab Docker network",
        "docker network create --subnet 172.20.0.0/16 ailab",
        check="docker network inspect ailab >/dev/null 2>&1",
    ))
    if p.mode == "B":
        # Validate the uploaded Origin cert + key BEFORE installing them: both
        # must be parseable PEM and their public keys must match, or nginx (and
        # Hysteria2) would only fail later with a cryptic handshake error. Fail
        # fast here with a clear message instead — this is the openssl pair-check
        # done by hand during Mode B bring-up, promoted into the install so a
        # mismatched/typo'd upload never reaches "verify".
        steps.append(Step(
            "cf-cert-validate", "validate Cloudflare Origin cert + key match",
            f"openssl x509 -in {host}/cloudflare-origin.pem -noout && "
            f"openssl pkey -in {host}/cloudflare-origin.key -noout && "
            f'[ "$(openssl x509 -in {host}/cloudflare-origin.pem -noout -pubkey | openssl md5)" = '
            f'"$(openssl pkey -in {host}/cloudflare-origin.key -pubout | openssl md5)" ]',
        ))
        steps.append(Step(
            "cf-origin-cert", "install Cloudflare Origin cert",
            # Docker creates an empty directory at a bind-mount path that does
            # not exist, so a host that ran another mode first has directories
            # here; `install` would then drop the files inside them.
            "for f in /etc/ssl/cloudflare-origin.pem /etc/ssl/cloudflare-origin.key; do "
            'if [ -d "$f" ]; then rm -rf "$f"; fi; done && '
            f"install -m 644 {host}/cloudflare-origin.pem /etc/ssl/cloudflare-origin.pem && "
            f"install -m 600 {host}/cloudflare-origin.key /etc/ssl/cloudflare-origin.key",
            allow_fail=True,
        ))
        # Hysteria2 is UDP/QUIC — it isn't behind nginx, so it needs its own
        # copy of the same cert. allow_fail matches cf-origin-cert above: if
        # the operator didn't supply a cert, Hysteria2 just stays unusable
        # rather than aborting the whole install.
        steps.append(Step(
            "hysteria-cert", "copy Cloudflare Origin cert for Hysteria2",
            "install -m 644 /etc/ssl/cloudflare-origin.pem /etc/hysteria/cert.pem && "
            "install -m 600 /etc/ssl/cloudflare-origin.key /etc/hysteria/key.pem",
            allow_fail=True,
        ))
    elif p.mode == "C":
        # First issuance uses --standalone, not --webroot: nginx's generated
        # config for mode C has `ssl_certificate` lines pointing at this very
        # cert, so nginx CANNOT start until the cert exists — but nginx is
        # also what would normally serve the webroot HTTP-01 challenge. That's
        # a chicken-and-egg deadlock (nginx isn't started until the later
        # compose-up step anyway). --standalone sidesteps it: certbot binds
        # host port 80 itself for the duration of this one-off run (port 80 is
        # free here — nginx hasn't claimed it yet) and releases it on exit,
        # before compose-up starts nginx for real. Ongoing renewal (the
        # long-running certbot service started later, in compose-up) still
        # uses --webroot, which is correct by then since nginx is up.
        dom = shlex.quote(p.server_domain)
        steps.append(Step(
            "le-issue", "issue Let's Encrypt cert (certbot standalone)",
            # --entrypoint overrides the certbot service's compose entrypoint
            # (a long-running renewal loop for the persistent compose-up
            # service) for this one-off invocation only — without it, `run`'s
            # appended command is silently dropped and the container just
            # sits on `certbot renew` (no-op, no cert yet) + `sleep 12h`
            # forever instead of ever issuing anything.
            # A web server left by an earlier install holds port 80, which
            # the standalone challenge needs; compose-up starts it again.
            f"cd {inst} && (docker stop nginx >/dev/null 2>&1 || true) && "
            f"docker compose -f {_compose_base(p)} run --rm "
            f"--publish 80:80 --entrypoint certbot certbot "
            f"certonly --standalone -d {dom} "
            f"--non-interactive --agree-tos --register-unsafely-without-email",
            # The certbot container's /etc/letsencrypt is bind-mounted from
            # {inst}/data/certbot/conf on the HOST (see docker-compose.vpn.yml
            # `./data/certbot/conf:/etc/letsencrypt`) — nginx resolves the
            # bare /etc/letsencrypt/... path correctly because it shares that
            # same mount from inside its own container, but this check (and
            # the hysteria-cert copy below) run directly on the host shell,
            # where bare /etc/letsencrypt is untouched and the real cert
            # lives at the host-side mount path instead.
            check=f"test -d {inst}/data/certbot/conf/live/{p.server_domain}",
        ))
        # Hysteria2 is UDP/QUIC — it isn't behind nginx, so it needs its own
        # copy of the cert Let's Encrypt just issued.
        steps.append(Step(
            "hysteria-cert", "copy Let's Encrypt cert for Hysteria2",
            f"install -m 644 {inst}/data/certbot/conf/live/{dom}/fullchain.pem /etc/hysteria/cert.pem && "
            f"install -m 600 {inst}/data/certbot/conf/live/{dom}/privkey.pem /etc/hysteria/key.pem",
        ))

    # ── 5. kernel + xray validation ───────────────────────────────────────
    steps.append(Step(
        "ip-forward", "enable IPv4 forwarding (WireGuard NAT)",
        "echo 'net.ipv4.ip_forward=1' > /etc/sysctl.d/99-archie.conf && "
        "sysctl -p /etc/sysctl.d/99-archie.conf",
    ))
    steps.append(Step(
        "xray-test", "validate Xray config",
        "/usr/local/bin/xray run -test -confdir /usr/local/etc/xray",
    ))

    # ── 6. host VPN services (independent of Docker) ──────────────────────
    host_units = "xray hysteria-server wg-quick@wg0 archie-apply-changes"
    if not p.no_fail2ban:
        host_units += " fail2ban"
    # `enable` for boot + `restart` (not `enable --now`) so our freshly-written
    # config/units take effect even if a package's own unit already started the
    # service (the Xray installer enables+starts its own unit at install time).
    # archie-apply-changes.service applies the dashboard's queued firewall
    # block/unblock commands (and the legacy config-restart fallback) — it was
    # shipped in staging/systemd/ but never enabled, so those commands were
    # silently dropped on every install until this step included it.
    steps.append(Step(
        "host-services", "enable + (re)start host VPN services",
        f"systemctl enable {host_units} && systemctl restart {host_units}",
    ))

    # The first account made in the dashboard is the owner. Before the dashboard
    # starts, leave a code that creating it will ask for, so the person who
    # installed the server is the one who can. Shown at the end of the install;
    # the dashboard removes it once the owner exists.
    code_file = setup_code_path(p)
    make_code = (
        "import json,secrets,sys;"
        "a='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';"
        "c=''.join(secrets.choice(a) for _ in range(12));"
        "json.dump({'code':'-'.join((c[:4],c[4:8],c[8:]))},open(sys.argv[1],'w'))"
    )
    steps.append(Step(
        "setup-code", "make the one-time code that creating the owner account asks for",
        f"mkdir -p {os.path.dirname(code_file)} && "
        f"(umask 077; test -s {code_file} || python3 -c {shlex.quote(make_code)} {code_file})",
    ))

    # ── 7. Docker network + compose stack ─────────────────────────────────
    # (ailab-net is created earlier, in §4, so le-issue's `docker compose run`
    # has it available — it's idempotent, no need to repeat it here.)
    files = _compose_files(p)
    services = " ".join(_compose_services(p))
    if p.prebuilt:
        # Option B — pull the sealed ghcr.io images, then start (no on-box build).
        steps.append(Step(
            "compose-up", "pull + start the dashboard/API containers",
            f"cd {inst} && docker compose {files} pull {services} && "
            f"docker compose {files} up -d {services}",
        ))
    else:
        steps.append(Step(
            "compose-up", "build + start the dashboard/API containers",
            f"cd {inst} && docker compose {files} up -d --build {services}",
        ))
        # The API runs its program files straight from the install folder.
        # `up -d` leaves a running API alone when only those files changed, so
        # after an upgrade it would keep running the previous version until
        # the next restart. Restart it, then check that it came back.
        steps.append(Step(
            "api-refresh", "restart the API on the current program files",
            f"cd {inst} && docker compose {files} restart vpn-api-v3 && "
            "for _ in $(seq 1 15); do "
            "[ \"$(docker inspect -f '{{.State.Running}}' vpn-api-v3 2>/dev/null)\" = true ] && exit 0; "
            "sleep 2; done; echo 'the API container did not come back'; exit 1",
        ))

    if p.needs_nginx:
        # `up -d` leaves a running web server alone when only the files it
        # mounts changed, so after a re-install or a change of mode it would
        # keep serving the previous configuration and certificate. A reload
        # is not enough: where a mounted path changed from a directory to a
        # file, the running container still sees the old directory. Recreate
        # the container, then check that it accepted its configuration.
        steps.append(Step(
            "nginx-refresh", "restart the web server on the current configuration",
            f"cd {inst} && docker compose {files} up -d --force-recreate --no-deps nginx && "
            "for _ in $(seq 1 10); do docker exec nginx nginx -t >/dev/null 2>&1 && exit 0; "
            "sleep 2; done; docker exec nginx nginx -t",
        ))

    # ── 8. firewall ───────────────────────────────────────────────────────
    if not p.no_firewall:
        steps.extend(_ufw_steps(p))

    # ── 9. traffic poller timer + host helper dependencies ────────────────
    # The poller talks to Xray's stats API over gRPC and the SSH country filter
    # loads nftables rules. Both are runtime telemetry / optional hardening, not
    # install-readiness dependencies: a missing package must not fail the
    # install, so this step never errors.
    _, install_prefix = _pkg_cmds(p)
    steps.append(Step(
        "helper-deps", "install host helper dependencies (best effort)",
        f"{install_prefix} python3-grpcio nftables >/dev/null 2>&1 || "
        "echo 'note: python3-grpcio/nftables not installed — traffic totals "
        "or the SSH country filter may be unavailable'",
    ))
    # The Xray geodata a fresh install gets lists only a handful of countries,
    # so the SSH country filter needs a full country database of its own. Kept
    # in geo/ (excluded from the stack sync above). Best effort: without it the
    # filter refuses to load and reports why; SSH stays open.
    steps.append(Step(
        "ssh-geo-data", "fetch the country database for the SSH country filter (best effort)",
        f"mkdir -p {inst}/geo && "
        f"curl -fsSL --max-time 180 -o {inst}/geo/geoip.dat.tmp "
        "https://github.com/v2fly/geoip/releases/latest/download/geoip.dat && "
        f"mv {inst}/geo/geoip.dat.tmp {inst}/geo/geoip.dat || "
        f"{{ rm -f {inst}/geo/geoip.dat.tmp; echo 'note: country database not "
        "downloaded — the SSH country filter will be unavailable'; }",
    ))
    # A new install does not leave SSH open to the whole world: it is limited to
    # the country the install is run from, and the operator widens or opens it
    # on the Security page. Left open when that country cannot be told. Never
    # on an upgrade, which keeps the operator's own setting.
    steps.append(Step(
        "ssh-geo-default", "limit SSH to the country this install is run from (best effort)",
        f"test -x {inst}/ssh-geo-allow.py && {inst}/ssh-geo-allow.py first-run || "
        "echo 'note: SSH country filter not set — SSH stays open to all countries'",
        allow_fail=True,
    ))
    # Never leave a failing timer behind when the script is absent.
    steps.append(Step(
        "poller-timer", "enable traffic poller if shipped",
        # Enable only when the script is present AND its gRPC module imports;
        # otherwise the unit would fail once a minute.
        "if test -f /opt/archie/scripts/traffic_poller.py && "
        "python3 -c 'import grpc' >/dev/null 2>&1; then "
        "systemctl enable --now archie-traffic-poller.timer; "
        "else "
        # Absent: stop+disable the timer AND the service, then clear any failed
        # state so a fresh install never finishes with a failed poller unit (the
        # unit may have fired once before this step on a host with prior history).
        "systemctl disable --now archie-traffic-poller.timer archie-traffic-poller.service >/dev/null 2>&1 || true; "
        "systemctl reset-failed archie-traffic-poller.timer archie-traffic-poller.service >/dev/null 2>&1 || true; "
        "fi",
    ))

    # Runs on a fresh install and on every upgrade (an upgrade keeps the old
    # files, so their old permissions have to be corrected here). Everything
    # that reads these files — the two containers, Hysteria2 and the host jobs —
    # runs as root, so nobody else on the server needs access.
    steps.append(Step(
        "restrict-state", "keep user data, settings and VPN passwords readable by root only",
        f"chmod 700 {inst}/vpn-api-v3 {inst}/vpn-dashboard-v3/data 2>/dev/null; "
        f"chmod 600 {inst}/vpn-dashboard-v3/.env.production /etc/hysteria/config.yaml 2>/dev/null; "
        "true",
    ))

    return steps


def setup_code_path(p: Params) -> str:
    """Where the dashboard looks for the setup code (its state directory)."""
    return f"{p.install_dir}/{'state' if p.prebuilt else 'vpn-api-v3'}/setup_code.json"


def read_setup_code(p: Params) -> str:
    """The setup code of a new install, or "" when there is none to show."""
    import json
    try:
        code = json.load(open(setup_code_path(p))).get("code")
    except (OSError, ValueError, AttributeError):
        return ""
    return code if isinstance(code, str) else ""


def _compose_base(p: Params) -> str:
    """The base compose file apply drives — image-based release compose for
    Option B, source-build compose otherwise."""
    return "docker-compose.release.yml" if p.prebuilt else "docker-compose.vpn.yml"


def _compose_files(p: Params) -> str:
    base = _compose_base(p)
    if p.mode == "A":
        return f"-f {base} -f docker-compose.modeA.yml"
    return f"-f {base}"


def _compose_services(p: Params) -> list[str]:
    if p.mode == "A":
        return ["vpn-api-v3", "vpn-dashboard-v3"]
    return ["nginx", "certbot", "vpn-api-v3", "vpn-dashboard-v3"]


def _ufw_steps(p: Params) -> list[Step]:
    out = [
        Step("ufw-ssh", "UFW allow SSH (avoid lockout)", "ufw allow 22/tcp", allow_fail=True),
    ]
    # If the customer chose "temporary public URL" for the wizard itself
    # (bootstrap.sh's ARCHIE_PUBLIC=1 path), it's bound to 0.0.0.0 and the
    # customer is actively watching this very install run through it. UFW's
    # default-deny would otherwise cut them off mid-install, right before
    # they see "Installed" — so keep its port open for as long as UFW is
    # managed by us. wizard.py can be stopped manually afterwards, which is
    # already the documented cleanup step.
    wizard_port = os.environ.get("ARCHIE_WIZARD_PORT", "").strip()
    if wizard_port.isdigit():
        out.append(Step("ufw-wizard", f"UFW allow install wizard {wizard_port}/tcp (temporary public access)",
                         f"ufw allow {wizard_port}/tcp", allow_fail=True))
    out += [
        Step("ufw-reality", "UFW allow Reality 443", "ufw allow 443/tcp"),
        Step("ufw-hy2", "UFW allow Hysteria2 2096/udp", "ufw allow 2096/udp"),
        Step("ufw-wg", "UFW allow WireGuard 51820/udp", "ufw allow 51820/udp"),
        # The Xray gRPC control API is sensitive — only the Docker bridge may reach it.
        Step("ufw-api", "UFW allow Docker→Xray api 10085",
             "ufw allow from 172.20.0.0/16 to any port 10085 proto tcp"),
    ]
    if p.mode == "A":
        # Mode A: Shadowsocks is a direct public protocol (clients dial it on the
        # public IP). The dashboard is published on the host IP (no domain), so
        # the web port is open too — the cloud firewall should still gate it.
        out.append(Step("ufw-ss", "UFW allow Shadowsocks 8388 (public)",
                        "ufw allow 8388/tcp"))
        out.append(Step("ufw-dash", "UFW allow dashboard 8080 (browser by IP)",
                        "ufw allow 8080/tcp"))
    else:
        # B/C: clients use the CDN-fronted protocols via nginx; SS stays internal.
        out += [
            Step("ufw-ss", "UFW allow Docker→Shadowsocks 8388",
                 "ufw allow from 172.20.0.0/16 to any port 8388 proto tcp"),
            Step("ufw-cdn", "UFW allow Docker→Xray CDN inbounds 10001-10006",
                 "ufw allow from 172.20.0.0/16 to any port 10001:10006 proto tcp"),
            Step("ufw-http",
                 "UFW allow 80 (Let's Encrypt/http)" if p.mode == "C" else "UFW allow 80 (nginx http)",
                 "ufw allow 80/tcp"),
            Step("ufw-tls", "UFW allow nginx TLS 8443", "ufw allow 8443/tcp"),
            Step("ufw-alt", "UFW allow alt TLS 2053", "ufw allow 2053/tcp"),
        ]
    out.append(Step("ufw-enable", "enable UFW", "ufw --force enable", allow_fail=True))
    return out


# ─────────────────────────────────────────────────────────────────────────────
# Execution
# ─────────────────────────────────────────────────────────────────────────────


def _run(cmd: str, log_path: str | None = None) -> int:
    """Run a shell command. If ``log_path`` is given, append the command and its
    combined output there (so a UI can show the live install log)."""
    if log_path:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(f"\n$ {cmd}\n")
            f.flush()
            return subprocess.run(["bash", "-c", cmd], stdout=f,
                                  stderr=subprocess.STDOUT).returncode
    return subprocess.run(["bash", "-c", cmd]).returncode


def run_plan(steps: list[Step], *, dry_run: bool, verbose: bool = False,
             on_step=None, log_path: str | None = None) -> int:
    """Execute the plan. Returns 0 on success, non-zero on the first hard fail.

    ``on_step(index, status)`` — optional callback fired as each step changes
    (``running`` / ``done`` / ``failed``), so a UI can stream live progress.
    """
    def emit(idx, status):
        if on_step:
            try:
                on_step(idx, status)
            except Exception:
                pass

    n = len(steps)
    for i, st in enumerate(steps, 1):
        head = f"[{i}/{n}] {st.name}: {st.desc}"
        if dry_run:
            info(head)
            print(f"      $ {st.sh}", file=sys.stderr)
            if st.check:
                print(f"      (skip if: {st.check})", file=sys.stderr)
            continue

        if st.check and _run(st.check, log_path) == 0:
            emit(i - 1, "done")
            ok(f"{head} — already satisfied, skipping")
            continue

        emit(i - 1, "running")
        info(head)
        if verbose:
            print(f"      $ {st.sh}")
        rc = _run(st.sh, log_path)
        if rc != 0:
            if st.allow_fail:
                emit(i - 1, "done")
                warn(f"{st.name} failed (rc={rc}) — continuing (non-fatal)")
                continue
            emit(i - 1, "failed")
            err(f"{st.name} failed (rc={rc}) — aborting")
            return rc
        emit(i - 1, "done")
        ok(f"{st.name} done")
    return 0


# ─────────────────────────────────────────────────────────────────────────────
# Self-check (§6)
# ─────────────────────────────────────────────────────────────────────────────


def _probe(cmd: str) -> bool:
    return _run(cmd) == 0


def self_check(p: Params, *, dashboard_url: str) -> list[tuple[str, bool, str]]:
    """Run the post-install probes. Returns [(label, ok, detail), ...]."""
    results: list[tuple[str, bool, str]] = []

    def add(label: str, cmd: str, detail: str = "") -> None:
        results.append((label, _probe(cmd), detail))

    add("Xray config valid", "/usr/local/bin/xray run -test -confdir /usr/local/etc/xray")
    add("Reality bound :443", "ss -tlnH 'sport = :443' | grep -q .")
    add("Hysteria2 bound :2096/udp", "ss -ulnH 'sport = :2096' | grep -q .")
    add("WireGuard bound :51820/udp", "ss -ulnH 'sport = :51820' | grep -q .")
    if p.mode == "A":
        add("Shadowsocks bound :8388", "ss -tlnH 'sport = :8388' | grep -q .", "")
    add("ailab network present", "docker network inspect ailab >/dev/null 2>&1")
    add("vpn-api-v3 running", "docker ps --format '{{.Names}}' | grep -q '^vpn-api-v3$'")
    add("vpn-dashboard-v3 running", "docker ps --format '{{.Names}}' | grep -q '^vpn-dashboard-v3$'")
    # Dashboard HTTP (Mode A is plain HTTP on :8080; B/C are TLS on :8443).
    # Mode C: resolve the domain to 127.0.0.1 instead of hitting real DNS —
    # verified live: a cloud instance often can't reach its own public IP over
    # the internet-facing route (AWS hairpin NAT), so probing the real domain
    # from inside the box itself gave a false "down" on a dashboard that
    # external clients could load fine. --resolve keeps the Host header/SNI
    # as the real domain (so nginx's server_name + TLS cert selection are
    # still exercised correctly) while avoiding the outbound self-connect.
    # Mode B is the opposite: the domain resolves to Cloudflare (not the box),
    # and the origin nginx allowlists Cloudflare IPs and denies everything else
    # (cloudflare-ips.conf ends in `deny all`). A --resolve to 127.0.0.1 hits
    # the origin directly from localhost, which the allowlist rejects with 403
    # — a false "down" on a perfectly healthy install. So for B, probe the real
    # domain through Cloudflare: an ordinary outbound connection to CF's edge,
    # no hairpin. Verified live on a Mode B EC2: localhost:8443/v3 -> 403,
    # via Cloudflare -> 200.
    resolve = ""
    probe_url = dashboard_url
    if p.mode == "A":
        # Mode A serves the dashboard as plain HTTP on the host's :8080 with no
        # vhost/Host-header matching, so self-probe over loopback. A cloud host
        # (AWS/GCP/etc.) usually can't reach its OWN public IP over the
        # internet-facing route (hairpin NAT) — probing the public IP false-failed
        # this check on a perfectly healthy install that external browsers loaded
        # fine. localhost:8080 is the same published port, so it reflects the
        # install itself, not the cloud firewall (mirrors the Reality check below).
        probe_url = dashboard_url.replace(p.server_ip, "127.0.0.1", 1)
    elif p.mode == "C" and p.server_domain:
        resolve = f"--resolve {shlex.quote(p.server_domain)}:8443:127.0.0.1 "
    # Hard timeouts so the check can NEVER hang the installer. Without these a
    # curl to an unreachable target (e.g. a cloud host that can't hairpin to its
    # own public IP) blocks for the full TCP timeout — a minute or more — leaving
    # a real user staring at a frozen verification screen. Bounded to a few
    # seconds it fails fast instead of hanging, for every mode.
    code = f"curl -ksS --connect-timeout 4 --max-time 8 {resolve}-o /dev/null -w '%{{http_code}}' " + shlex.quote(probe_url)
    if p.mode == "B":
        # In Cloudflare mode the web server admits Cloudflare's addresses only,
        # so a request from this host is refused (403) on a healthy install.
        # Ask the dashboard container directly, and separately confirm that the
        # web server is up and refusing.
        code = ("curl -sS --connect-timeout 4 --max-time 8 -o /dev/null -w '%{http_code}' "
                "http://$(docker inspect -f '{{range .NetworkSettings.Networks}}"
                "{{.IPAddress}}{{end}}' vpn-dashboard-v3):3000/v3/login")
        add("Web server up, open to Cloudflare only",
            "for _ in $(seq 1 10); do "
            "c=$(curl -ksS --connect-timeout 4 --max-time 8 -o /dev/null -w '%{http_code}' "
            "https://127.0.0.1:8443/v3/login); "
            "echo \"$c\" | grep -qE '^(403|200|30[1278])$' && exit 0; sleep 2; done; exit 1",
            "https://127.0.0.1:8443")
        dashboard_url = "dashboard container, direct"
    # 301 is included alongside the other redirect codes: nginx's own
    # trailing-slash normalization (/v3 -> /v3/) returns 301, which is a
    # healthy response, not a failure — verified live (nginx access log
    # showed "GET /v3 ... 301", dashboard was actually fine).
    # A freshly-built dashboard container needs a few seconds for Next.js to
    # start serving after `docker compose up` returns, so a single probe here
    # races the warm-up and false-fails on a perfectly healthy install (seen
    # live: check ran ~5s after container start, dashboard was 200 moments
    # later). Retry for ~40s and pass the instant it responds. Each curl keeps
    # its own hard timeout, so the loop is bounded — it exits early on success
    # and can't hang.
    check = (
        f"for _ in $(seq 1 20); do "
        f"c=$({code}); "
        f"echo \"$c\" | grep -qE '^(200|301|302|307|308)$' && exit 0; "
        f"sleep 2; done; exit 1"
    )
    add("Dashboard responds", check, dashboard_url)
    # vpn-api runs in python:3.12-slim (no curl) and listens only on the ailab
    # network (:5900). Probe /vpn-api/stats from inside the container with
    # python's stdlib, authenticating with the container's own API token.
    add("vpn-api serving (:5900)",
        "docker exec vpn-api-v3 python3 -c "
        "'import os,urllib.request,sys; "
        "r=urllib.request.Request(\"http://127.0.0.1:5900/vpn-api/stats\","
        "headers={\"Authorization\":\"Bearer \"+os.environ.get(\"API_AUTH_TOKEN\",\"\")}); "
        "sys.exit(0 if urllib.request.urlopen(r,timeout=5).status==200 else 1)'")
    # Reality handshake to the decoy SNI. Probe 127.0.0.1 (not the public IP) so
    # the check reflects the install, not the cloud firewall: on EC2/VPS the host
    # usually can't reach its own public IP:443 unless the security group allows
    # it. A pass returns the decoy site's real cert (Reality borrowed it).
    sni = shlex.quote(p.reality_sni)
    results.append((
        "Reality TLS handshake (local)",
        _probe(f"echo | timeout 8 openssl s_client -connect 127.0.0.1:443 -servername {sni} "
               f"</dev/null 2>/dev/null | grep -q 'CONNECTED'"),
        f"sni={p.reality_sni}",
    ))
    return results


def print_self_check(results: list[tuple[str, bool, str]]) -> bool:
    """Print a report. Returns True if all hard checks passed."""
    all_ok = True
    for label, passed, detail in results:
        mark = "[+]" if passed else "[x]"
        tail = f"  ({detail})" if detail else ""
        print(f"  {mark} {label}{tail}")
        if not passed:
            all_ok = False
    return all_ok
