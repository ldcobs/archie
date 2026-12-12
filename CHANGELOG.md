# Changelog

Notable changes to Archie, by release. Each release ships a checksum-verified
installer package (`archie-<version>.tgz` + `.sha256`).

## v0.1.17 — 2026-12-11

**New installs start closed: a setup code for the owner account, the web port
for Cloudflare only, SSH limited to your country. And the installer no longer
stops on a brand-new server.**

Fixed:

- **The installer no longer stops on a brand-new server.** Right after its
  first start, a server usually runs its own system update and holds the
  package lock for a few minutes. The install stopped at its second step
  ("install base packages"). It now waits for the lock, up to ten minutes.

Safer by default, **on new installs**:

- **Creating the owner account asks for a setup code.** Until now the first
  person to open a new dashboard could create the owner account. The installer
  now shows a one-time setup code at the end of the install, and the first-run
  page asks for it. Wrong codes are limited like wrong passwords. The code is
  removed once the owner account exists.
- **The web port answers Cloudflare only** (Cloudflare mode). The web server
  already refused visitors that did not come through Cloudflare. A firewall
  rule now drops them before they reach it, so the server no longer shows
  that port to the rest of the internet. The other VPN ports are not touched.
  One switch on the **Security** page turns it off or on (admins only).
- **SSH is limited to the country you install from.** The "SSH access by
  country" filter on the Security page used to start switched off. A new
  install switches it on with one country: the one the install is run from.
  Add countries or switch it off on the Security page. If the installer cannot
  tell the country, SSH stays open as before and it says so.

**Upgrading changes none of these on a server that is already running.** After
upgrading a Cloudflare install you can switch on "Web port for Cloudflare
only" yourself on the Security page; do it while signed in through your
Cloudflare address, the page refuses otherwise. See "Closed by default" in the
install and operations guide, including the way back if you lock yourself out.

How this release was tested: a new install and an upgrade from v0.1.16 on a
test server in Cloudflare mode, with a self-made certificate and a second
machine standing in for Cloudflare; a new install in the no-domain mode through
the setup wizard, including its last page showing the code; the web port rule
over IPv6 (with a test network on the server); the new pages in a browser.
**Not tested:** behind Cloudflare itself, and a server install in the
Direct-TLS mode (only the installer's own tests were run for it). The full list
of what was and was not checked is in `docs/public/SECURITY_TESTING.md`.

## v0.1.16 — 2026-12-11

**Several servers with one set of keys (Preview), and a fix for the CDN
WebSocket routes on installs with a domain.**

Fixed:

- **The WebSocket routes work on an install with a domain.** On installs made
  with a domain (Cloudflare or direct TLS), the three WebSocket routes
  (VLESS, VMess and Trojan over WebSocket) answered "not found": the web
  server did not pass the server's name on to the VPN service. No key could
  connect through them. New installs are correct, and **an upgrade corrects
  an existing install**: it changes exactly those three lines of your web
  server configuration and reloads the web server. Installs without a domain
  were not affected.

New, marked **Preview** in the menu (it works on our own servers; treat it as
new):

- **Multi-Server.** A second Archie server can join the first one as a
  *node*. The first server (the *main*) sends its keys to every node each
  minute, so the same keys work on all of them and you manage them in one
  place. On the main, open **Multi-Server**, add a node, and run the command
  it shows once on the other server (which must already have Archie
  installed). See "Several servers" in the install and operations guide.
- **One profile for all servers.** A key's profile lists the routes of the
  main and of every node. Devices get the new routes the next time the app
  refreshes the profile; no new link is needed. A node that is blocked or not
  reached for ten minutes is left out.
- **Hysteria2 and WireGuard on nodes.** Hysteria2 works on a node as soon as
  it joins. WireGuard clients of the main are sent to every node; each server
  has its own WireGuard file for a client, offered on the invite page.
- **Take over when the main is down.** With a takeover password set, a node
  can be promoted to main from its own dashboard, and the old main can take
  the role back later.
- **Versions.** The Multi-Server page shows the version each server runs and
  warns when they differ. Upgrade each server on its own, the main first.

Changed:

- **Update notice.** When a newer Archie release exists, the menu shows
  "Update" next to Packages and the Dashboard page shows one line. For this
  the dashboard asks GitHub for the newest release number while you are
  signed in (at most every 12 hours; nothing about your server is sent).
  `UPDATE_CHECK=off` turns it off.
- **Gateways** is marked Preview in the menu.
- **WireGuard files** take the server's key, port and address from the
  server itself.

Not yet tested by us: a fresh install and an upgrade of this version on a
blank server (the same code runs on our own two servers); the gRPC routes
through a CDN.

## v0.1.15 — 2026-12-10

**Fixes for installs that use a domain (Cloudflare or direct TLS), and two API
fixes. The dashboard is unchanged from v0.1.14. Installs without a domain were
not affected by the first two items.**

Fixed:

- **The owner account can be created on a new install with a domain.** The
  setup page answered "Cross-site request refused", and so did every other
  change made in the dashboard: the web server did not pass the visitor's
  host on to the dashboard.
- **A key's profile link and QR code work on an install with a domain.** They
  answered "not found" (404) because the web server sent them to the wrong
  service.
- **Upgrading corrects an existing install.** An upgrade keeps your web server
  configuration, so it now corrects exactly these two lines in it and reloads
  the web server. Nothing else in that file is touched.
- **Restarting the VPN service from the dashboard always acts on the VPN
  service itself**, also when another program on the server has "xray" in its
  command line.
- **Gateways: requests for the server's own name always leave directly**,
  whichever gateway a key uses, so the dashboard and profile links stay
  reachable for gateway keys.

Upgrade: unpack the new release and run its installer with `--upgrade` and the
mode your server was installed in. Users, keys and settings are kept.

## v0.1.14 — 2026-12-08

**Dashboard fixes. The installer and the API are unchanged from v0.1.13.**

Fixed:

- **A key's card opens when its user is online over Hysteria2 only.** The
  card stayed closed because a Hysteria2 session is not counted as a
  connection in the Xray log.
- **Devices page, Flows: each connection shows the route it really came in
  on.** Every row used to show the key's first protocol, whatever route the
  connection used.
- **Devices page, Flows: Trojan TLS connections are listed.** They arrive
  through the server's own proxy and were left out; they now appear marked
  "through the server proxy".
- **The Clash profile is valid YAML.** Lists in the generated profile were
  written on the wrong line, so strict clients could refuse it.

Added:

- **`?format=stable` on a profile link.** Every route once, in a fixed order,
  with a failover group, for client apps that follow a group sent in the
  profile. Some popular apps ignore such groups and balance the routes
  themselves.

Upgrade: unpack the new release and run its installer with `--upgrade`, as
for earlier releases. Keys, users and settings are kept.

## v0.1.13 — 2026-12-07

**Languages, working gateways, and a fix that keeps the VPN engine running
after a restart request. Upgrading is recommended for every install.**

Fixed:

- **The VPN engine (Xray) starts again after the dashboard restarts it.** On
  an installed server a restart asked for by Archie — from the Telegram bot,
  or by a gateway change — could leave Xray stopped until someone started it
  by hand. The Xray service now restarts after every stop Archie asks for.
  Applied on install and on upgrade.
- **Gateways can be added, edited and assigned.** In earlier releases these
  actions always answered "Invalid JSON", so the Gateways page could not
  create anything.
- **The Xray configuration keeps its file permissions when Archie rewrites
  it.** Where Xray runs as another user it could no longer read the file on
  its next restart.
- **A failed restart is reported as failed**, and the previous configuration
  is put back. Before, Archie could report "healthy" while Xray was down.
- **Security page: the "Repeat offenders" card shows a real number** — the
  addresses banned more than once in the current ban log (about a week). It
  used to show a fixed number.

New:

- **Four languages on every page:** English, Russian, Spanish and Brazilian
  Portuguese. One language chooser sits at the bottom of the menu and on the
  sign-in, set-up and invite pages. With nothing chosen, Archie follows the
  browser's language. The translations have not yet been reviewed by native
  readers; corrections are welcome.
- **Gateways page reworked:** live status for each gateway, a connection
  test, its settings shown and editable, and the keys that use a gateway are
  chosen in the gateway form. One save restarts Xray once.

Upgrade note: run the new installer with `--upgrade` and the same mode as the
original install. Keys, users and settings are kept; expect a short
interruption while the services restart.

## v0.1.12 — 2026-11-29

**Security hardening release. Upgrading is recommended for every install.**

Fixed:

- **Password guessing is now limited.** After 10 wrong passwords for one
  account (or 30 from one address) within 15 minutes, further sign-in attempts
  are refused for a while. Before, there was no limit. A sign-in with an
  unknown account name now takes as long as one with a wrong password.
- **The Telegram bot endpoint accepts calls from Telegram only.** Before, a
  forged call could trigger the bot's actions — restart the VPN engine or
  queue a firewall block — on servers where the endpoint is reachable from
  the internet (installs with a domain). It is now registered with a secret
  that every call must carry, and it refuses everything when no bot is
  configured. If you use the bot, keep `TELEGRAM_WEBHOOK_URL` set: the secret
  is registered with Telegram when the API starts.
- **Read-only accounts no longer receive keys from the inbound list.** A
  "viewer" account could read the server's private key and user credentials
  there. Operators and above are unchanged.
- **The last owner account cannot be disabled or demoted.** Doing so reopened
  the first-run set-up page to anyone who could reach the dashboard. Password
  changes for existing accounts now follow the 10-character rule.
- **Requests that change something must come from the dashboard itself.**
  A request sent by another website in your browser is refused.
- **Browser security headers** on every response (content policy, no
  sniffing, framing limited to the dashboard, referrer and permissions
  policy; HSTS when the dashboard is served over HTTPS). API answers are
  marked not to be cached.
- **Files with user data, settings and VPN passwords are readable by root
  only** on the server. Applied on install and on upgrade.
- **The dashboard image no longer contains a package manager**, which carried
  advisories unrelated to Archie; the base system is updated when the image
  is built.
- **An upgrade now restarts the API.** Before, an upgrade replaced the API's
  program files but left the old program running until the next restart or
  reboot, so API fixes did not take effect at once.
- The installer checks that a domain name is a domain name.

New:

- **Settings → Location lookups.** Archie asks the outside service
  ip-api.com where IP addresses are (attack map, country and provider next to
  connections, device checks). Without a key these lookups travel over plain
  HTTP. You can now turn them off, or enter a paid ip-api.com key to send
  them over HTTPS. They stay on by default.
- **Update notice on the Packages page.** The page says when a newer Archie
  release exists. For this it asks GitHub for the newest release number, at
  most every 12 hours and only when the page is opened; `UPDATE_CHECK=off`
  disables it.

Known and not changed in this release:

- **Direct mode still serves the dashboard over plain HTTP on port 8080.**
  Limit who can reach that port with your firewall, or use a mode with a
  domain. HTTPS for Direct mode is planned as its own release.
- Signing out does not end a session on the server; a session ends after 12
  hours. Multi-factor sign-in and an audit log of administrative actions do
  not exist yet.
- An account whose name is being guessed can be kept waiting by the guesser.
  Restarting the dashboard container clears the counters.

**How to update.** Download this release and run its installer with
`--upgrade` and the mode your server was installed in. Users, keys and
settings are kept.

**How this release was checked.** On a throwaway server, with this exact
package: a fresh install in Direct mode, and an upgrade from v0.1.11. After
each: the installer's 11 self-checks, the access rules for all four account
roles, and real traffic through a VPN link (after the upgrade also through a
link issued before it). Each fix above was exercised directly: the sign-in
limit, the refusal of cross-site requests, the headers, forged Telegram calls
(accepted by v0.1.11, refused by this release), keys hidden from a read-only
account, the last-owner rule, file permissions, and a packet capture showing
that no lookup leaves the server while lookups are switched off. A passive web
scan (OWASP ZAP baseline) reported no failures and seven low-level warnings;
an image scan (Trivy) found no known vulnerabilities in the dashboard image.
Not checked for this release: the two domain modes on a fresh server, the paid
lookup key, e-mail delivery. This is internal testing, not an independent
audit.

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
