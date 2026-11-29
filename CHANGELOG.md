# Changelog

Notable changes to Archie, by release. Each release ships a checksum-verified
installer package (`archie-<version>.tgz` + `.sha256`).

## v0.1.7 — 2026-11-29

**How this release was checked.** Installed from the release package on a
fresh Ubuntu 24.04 server in Direct mode: the installer's own checks passed, a
user was created, real traffic went through the VPN, and the features below
were exercised on that server. The CDN-fronted and Direct-TLS modes, RPM-family
hosts and the pre-built image option were **not** re-validated for this release.

**Updating an existing install** in place was not tested for this release.
Back up your install directory and `/usr/local/etc/xray/config.json` first.

- **Dashboard — online status.** A user is shown as *Online · protocol* or
  *Offline*, nothing in between. Online means data moved in the last minute on
  any protocol, including Hysteria2. The key badge appears only when a key
  cannot connect (disabled or expired).
- **Dashboard — "Last IP"** is the address used most recently, so a device that
  moves from Wi-Fi to a mobile network is shown correctly at once.
- **Devices.** The server's own address is never counted as a user device.
- **Security page — SSH access by country.** Optionally allow SSH logins only
  from chosen countries. VPN ports are never filtered. Ships switched off; the
  server's own address is always allowed.
- **Security page.** Block / Unblock button beside each detected address, and
  "Block all detected". SSH protection thresholds set in the dashboard are now
  enforced on the host.
- **Hysteria2 users follow the user list.** Creating a user or rotating a key
  updates the Hysteria2 credentials automatically.
- **Key access hardening.** Subscription, QR and WireGuard-profile links refuse
  keys that are disabled, expired or unknown to the server.
- **Installer.** Ships the host traffic reporter (runs every minute) and the
  SSH country filter, with paths set for the install directory; installs their
  dependencies without failing the install if a package is unavailable. The
  filter gets its own full country database, because the one a new server
  starts with lists only a few countries.

## v0.1.6 — 2026-11-28

**Security fix — update recommended for every install.**

- Two read-only control-plane endpoints, `/v3/vpn-api/stats` and
  `/v3/vpn-api/inbounds`, answered without authentication. Anyone who could
  reach the dashboard hostname could read user labels, client IP addresses,
  visited hostnames, and client connection IDs. Both endpoints now require the
  API token, like the rest of the control plane.
- The installer's post-install check authenticates when probing the API.

**After updating, rotate every user's key** (dashboard → VPN Users → Rotate /
Regenerate Key) and hand out the new profiles: connection IDs issued before the
update should be treated as exposed.

**Updating an existing install** (default source-build mode, installed under
`/opt/archie`):

```bash
cd /tmp
curl -fsSLO https://github.com/ldcobs/archie/releases/download/v0.1.6/archie-0.1.6.tgz
curl -fsSLO https://github.com/ldcobs/archie/releases/download/v0.1.6/archie-0.1.6.tgz.sha256
sha256sum -c archie-0.1.6.tgz.sha256
tar -xzf archie-0.1.6.tgz
sudo cp /opt/archie/vpn-api-v3/vpn-api.py /root/vpn-api.py.pre-0.1.6
sudo cp archie-0.1.6/api/vpn-api.py /opt/archie/vpn-api-v3/vpn-api.py
sudo docker restart vpn-api-v3
```

Only the control-plane container restarts; VPN connections are not interrupted.
To confirm, `curl -s -o /dev/null -w '%{http_code}\n' https://your-domain.example/v3/vpn-api/stats`
should print `401`.

## v0.1.5 — 2026-07-08

- Add-on integrations validate live credentials in the setup wizard:
  - **AbuseIPDB** — key checked against the reporting API.
  - **Telegram** — bot token checked, with an optional test message.
  - **SMTP** — connection, STARTTLS/SSL, and login checked.
- Telegram setup reminds you to `/start` your bot before testing.

## v0.1.4 — 2026-07-08

- Installer reliability improvements for the post-install dashboard check.

## v0.1.3 — 2026-07-08

- Direct-mode installs verify the dashboard locally once setup completes.
- Setup values are applied to the running dashboard automatically.
- Added the Archie favicon.

## v0.1.2 — 2026-07-07

- First public release.
- Deployment values (server IP, domain, keys) are supplied at install time —
  never baked into the source.
