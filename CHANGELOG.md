# Changelog

Notable changes to Archie, by release. Each release ships a checksum-verified
installer package (`archie-<version>.tgz` + `.sha256`).

## v0.1.11 — 2026-11-29

**Security and transparency release.**

- **E-mail library updated** (nodemailer 6.10.1 to 10.6.1). This closes the
  item listed as still open in v0.1.10. The library is used only when an
  administrator sends an invitation or a test message by e-mail. With this
  update the dependency check for the dashboard reports no known advisory.
- **New "Packages" page in the dashboard** (heading "Software inventory").
  It shows the Archie version on the server, every software package built into
  the dashboard with its licence, and the security advisories known for each
  package. Signed-in accounts only.
  - The advisory list is fixed when a release is built and shows the date of
    the check. Your server contacts no outside service for it; advisories
    published later appear after you upgrade.
  - When an advisory is listed, the page says what to do (upgrade Archie; the
    packages cannot be updated one by one) and what the advisory means for
    Archie.
  - Not covered: Xray, Hysteria2, WireGuard and the operating system, which
    are installed on the server itself.
- **Release rule:** a release is not built while a high or critical advisory
  for a bundled package has neither a fix nor a written assessment.

**How to update.** Download this release and run its installer with
`--upgrade` and the mode your server was installed in. Users, keys and
settings are kept.

**How this release was checked.** A server running v0.1.10 with accounts in
every role and a VPN user was upgraded to this version. Afterwards: role
checks on 15 requests behaved as intended, the dashboard pages loaded, the
Packages page reported version 0.1.11 with no known advisory, a test e-mail
sent from the dashboard arrived at a test mail server on the same host, users
and keys were unchanged, and real traffic passed through the VPN with a link
issued before the upgrade.

**Not checked:** sending through a commercial mail provider; the translations
of the new page have not been reviewed by native speakers.

## v0.1.10 — 2026-11-29

**Security release. Update as soon as you can.**

- **Web framework updated** from Next.js 16.2.7 to 16.4.6. The older version
  has published security advisories, some of them critical and reachable
  without signing in.
- **Image optimisation service switched off.** The dashboard only shows its
  own logos, so the service is not needed; it is now disabled and requests to
  it are refused.
- **Three read-only API endpoints now check the caller's role**
  (blocked-device list, protection mode, security thresholds). Before this
  release they could be read without a valid session.
- The `X-Powered-By` header is no longer sent.
- A permanent test now fails the build if any dashboard API handler is added
  without a role check.

**How to update.** Download this release and run its installer with
`--upgrade` and the mode your server was installed in. Users, keys and
settings are kept. See "Upgrades and backups" in the install guide.

**How this release was checked.** A server running v0.1.9 with accounts in
every role was upgraded to this version. Before the upgrade the three endpoints
answered a request with an invalid session; after it they refused. All role
checks behaved as intended, the dashboard pages loaded, users and keys were
unchanged, and real traffic passed through the VPN. The individual framework
advisories were not exploit-tested; the fix is the upgrade itself.

**Still open:** the e-mail library used for invitation e-mails has published
advisories that need a major-version update. It is used only when an
administrator sends an invitation by e-mail.

## v0.1.9 — 2026-11-29

v0.1.9 is a documentation and installer-messaging release. Runtime behavior is
unchanged from v0.1.8. It clarifies the distinction between an in-place
upgrade, which preserves users and keys, and changing deployment mode, which
creates new credentials. Archie continues to refuse destructive installation
over a populated server.

- **Installer.** Before asking for confirmation, the installer now says which
  of three things the run is: an upgrade (keys, users and settings kept), a new
  install over an existing one, or a change of mode. For the last two it states
  that every existing user is removed and that links already handed out stop
  working. The refusal on a server that has users names a change of mode when
  that is the cause, and shows how to keep the users instead.
- **Install guide.** "Changing mode is not an upgrade" is stated on its own.
  The mode changes tested for v0.1.8 were run on servers without users: they
  show that the new mode comes up correctly, not that users survive.
- **Validation gap, stated.** In CDN-fronted mode a CDN-issued origin
  certificate and the "Full (strict)" SSL setting have not been validated; the
  test runs used a self-signed certificate with the setting "Full".

**How this release was checked.** Automated tests run the real installer
script for the three cases. The new messages were not run on a server; the
install, upgrade and mode-change paths themselves are those validated for
v0.1.8.

## v0.1.8 — 2026-11-29

**Important if you already run Archie.** Installers up to v0.1.7 **erase the
users and replace the server keys** when run over an existing install, even
with `--upgrade`. Do not re-run a v0.1.7 or older installer on a server that
has users. Use this release to update: see "Upgrades and backups" in the
install guide.

**How this release was checked.** On fresh Ubuntu 24.04 servers, with real
traffic through the VPN after each step: new installs in all three modes;
upgrades from v0.1.6 in all three modes (users, keys and links issued before
the upgrade kept working); a restore from the upgrade backup; and a change of
mode from Direct and from Direct-TLS to CDN-fronted. The CDN-fronted runs used a
self-signed certificate with the CDN's SSL mode set to "full", not a
CDN-issued origin certificate. RPM-family hosts and the pre-built image option
were **not** validated.

- **Real upgrade.** `--upgrade` now backs up to `/var/backups/archie/` and then
  replaces only the program. Server keys, users, certificates, settings and
  dashboard data are kept. There is no automatic roll-back.
- **No accidental wipe.** A plain install over a server that has users is
  refused. `--reinstall` is the explicit way to wipe and start over. The setup
  wizard refuses as well.
- **Changing mode on the same server** now works: certificate files are put in
  place correctly on a server that ran another mode first, and the web server
  is restarted on its new configuration and certificate.
- **CDN-fronted mode:** the installer's final check no longer reports a
  failure on a healthy install (the web server admits the CDN's addresses only,
  so a local request is refused by design).
- **Direct-TLS and CDN-fronted modes:** plain `http://` now redirects to the
  dashboard on port 8443 instead of port 443.
- **Direct-TLS mode:** re-installing no longer deletes the issued certificate
  or fails to obtain one while the previous web server is running.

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
