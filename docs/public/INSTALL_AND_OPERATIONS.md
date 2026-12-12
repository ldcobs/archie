# Archie — Install & Operations

How to stand Archie up on a host you control, and how to operate it. This is the
operator-facing guide; placeholders such as `your-domain.example` and
`your-server-ip` stand in for your own values.

---

## 1. What you need

- A host you control: a cloud server, a virtual machine, or a local machine.
- A modern Linux distribution (Debian/Ubuntu families are the primary target;
  enterprise RPM families are supported on a best-effort basis).
- Container runtime and the standard system tools (the installer checks for these
  and helps install what is missing).
- Optionally, a domain name and/or a CDN account, depending on the install mode
  you choose below.

Archie runs as a **hybrid stack**: the VPN engines run on the host, and the
management dashboard, API, and reverse proxy run in containers alongside them.

---

## 2. Choose an install mode

One decision shapes the rest of the setup:

| Mode | Best for | Domain | Certificate | Notes |
|------|----------|--------|-------------|-------|
| **Direct** | Fastest setup; personal use; restricted networks | Not required | Not required | TLS-camouflaged + UDP + native VPN. Simplest, hardest to block. |
| **CDN-fronted** | CDN-fronted setup | Required | Provided by your CDN | Adds CDN-frontable transports; routes supported transports through your CDN. |
| **Direct-TLS** | Full protocol set without a CDN | Required | Issued automatically | Adds TLS transports using publicly trusted certificates. |

**Direct** mode is the recommended starting point and the right choice for a
local machine or virtual machine, where publicly trusted certificates cannot be
issued for a private address.

---

## 3. Install

On a fresh server, install with a single public command — no account, no token,
nothing to download by hand:

```bash
curl -fsSL https://raw.githubusercontent.com/ldcobs/archie/main/install/bootstrap.sh | sudo bash
```

This downloads a version-pinned, checksum-verified package from the project's
public GitHub Releases, extracts it to `/opt/archie`, and starts a **guided web
setup wizard**. It does not change anything on the host until you confirm at the
wizard's Review step. The bootstrap asks how you want to reach the wizard:

- **SSH tunnel** (default, recommended) — the wizard binds to `127.0.0.1` only
  and is never exposed to the internet. The bootstrap prints the exact command:
  ```bash
  ssh -L 8899:localhost:8899 <user>@<your-server>   # then open http://localhost:8899
  ```
- **Temporary public URL** — the wizard binds `0.0.0.0`, gated by a one-time
  token in the URL. No SSH needed; stop it as soon as setup finishes.

Prefer to drive it from a checkout instead of the wizard? The same installer is
scriptable with flags, so it can run fully unattended for automated provisioning:

```bash
# Guided:
./install.sh

# Unattended example (direct mode):
./install.sh --mode=direct --yes
```

Either way, the installer:

1. Detects the environment (operating system, architecture, public address,
   container runtime, open ports).
2. Installs the host-side VPN engines and the container stack.
3. Generates fresh cryptographic material for your installation — never reuse
   keys from documentation or another install.
4. Builds your configuration from the values you provide or that were detected.
5. Provisions certificates for the chosen mode where required.
6. Applies firewall rules for exactly the protocols you enabled.
7. Runs a **post-install self-check** that each service is listening and
   reachable.
8. Prints the first-run URL and, from v0.1.17, a one-time **setup code**.

> The installer creates configuration and cryptographic keys. It does **not**
> create any default administrator password — the first time you open the
> dashboard, you create the owner account through a guided setup step. From
> v0.1.17 that step asks for the setup code the installer showed, so only the
> person who installed the server can create the owner account.

---

## 4. First run

1. Open the URL the installer prints (for example,
   `https://your-domain.example/`).
2. Create the owner account. From v0.1.17 the page asks for the **setup
   code** shown at the end of the install. If you no longer have it, read it
   on the server: `sudo cat /opt/archie/vpn-api-v3/setup_code.json`. The code
   is removed once the owner account exists.
3. Create your first access key, or send an invite.
4. Optionally configure email delivery (see §6) so invites can be emailed.

---

## 5. Day-to-day operations

- **Access keys.** Create, group, rotate, disable, and delete keys. Set per-key
  traffic limits, expiry, and a device limit; those three are enforced
  automatically. New devices, new countries and other unusual activity are
  flagged for you to review and block — they are not blocked automatically.
- **Invites.** Generate a branded invite link or QR code; the recipient
  self-provisions through the onboarding page. Resend access to an existing user
  at any time.
- **Security.** Watch live connections and the attack map; review and act on
  threats; approve, reject, or block devices; choose the protection mode that
  governs automated banning.
- **Server health.** Monitor engine and service status, traffic, and resource
  use from the dashboard.
- **Packages.** See which Archie version the server runs, every software
  package built into the dashboard with its licence, and the security
  advisories known for those packages when the release was built. The list
  does not update by itself; advisories published later appear after you
  upgrade. Xray, Hysteria2, WireGuard and the operating system are not part
  of this list. Archie also tells you when a newer release exists (a label
  in the menu and one line on the Dashboard page): for that the dashboard
  asks GitHub for the newest release number while you are signed in (at most
  every 12 hours; nothing about your server is sent). Set `UPDATE_CHECK=off`
  in the dashboard environment to turn this off.
- **Sign-in protection (v0.1.12 and later).** After 10 wrong passwords for
  one account within 15 minutes, further attempts for that account are
  refused until the oldest attempt is 15 minutes old. If you are locked out
  while someone is guessing at your account, restart the dashboard container
  (`docker restart vpn-dashboard-v3`) to clear the counters, then sign in.
- **Location lookups (v0.1.12 and later).** To show a country and provider
  next to connections, draw the attack map and check devices, Archie asks the
  outside service ip-api.com about IP addresses of your users and of
  attackers. Without a key that service answers only over plain HTTP, so
  these addresses travel unencrypted. Under **Settings → Location lookups**
  you can turn the lookups off (country, provider and the attack map then
  stay empty for new addresses) or enter a paid ip-api.com key, which moves
  them to HTTPS.

### Closed by default (v0.1.17 and later)

A **new** install starts with two doors closed. An upgrade never changes
either setting on a server that is already running. Both are on the
**Security** page.

- **Web port for Cloudflare only** (Cloudflare mode). Visitors reach the
  dashboard and the web VPN routes through Cloudflare, so the web port on the
  server (TCP 8443) only has to answer Cloudflare. With this on, the server
  drops everyone else before they reach the web server. The other VPN ports
  are not affected. Cloudflare's published address ranges are built in and
  checked for additions once a week. Switching it needs an admin, and the page
  refuses to switch it on when you are not coming through Cloudflare yourself.
  *Way back if the dashboard stops answering:* log in over SSH and run
  `sudo /opt/archie/web-cloudflare-only.py off`. That opens the port until
  the server next restarts; then switch it off on the Security page to keep
  it off.
- **SSH access by country.** A new install allows SSH only from the country
  the install was run from. Add countries, or untick the box to open SSH to
  every country. VPN connections are never filtered by country. If the
  installer could not tell your country, the filter stays off and the install
  log says so.
  *Way back if SSH refuses you:* untick the box on the Security page; or
  connect to the VPN first and then use SSH (the server's own address is
  always allowed); or use your provider's console and run
  `sudo /opt/archie/ssh-geo-allow.py off`, which opens SSH until the server
  next restarts, long enough to change the setting on the Security page.

### Several servers (Preview, v0.1.16 and later)

Two or more Archie servers can share one set of keys. One server is the
**main**: you create and manage keys there. Every other server is a **node**:
it receives the keys from the main each minute and serves them.

1. Install Archie on the second server as usual (any install mode) and create
   its owner account.
2. On the main, open **Multi-Server**, add the node (a name and the address
   of its dashboard), and copy the command it shows. The command contains a
   one-time token: treat it like a password.
3. Run that command once on the second server
   (`sudo bash install/node-join.sh <token>` from the install directory).
   Within about two minutes the node shows the main's keys.

What to know:

- **Keys are managed on the main only.** A node's own key list is replaced by
  the main's when it joins.
- **One profile.** A key's profile lists the routes of every server; devices
  pick them up when the app refreshes the profile. WireGuard has one file per
  server (download them from the invite page). Making a WireGuard client is
  still done on the main, outside the dashboard.
- **If the main is down.** Set a takeover password on the main's
  Multi-Server page beforehand. With it, a node's Multi-Server page offers
  **Promote to Main**; the old main's page later offers **Take back as
  main**. Without the password a node keeps serving the keys it has but
  cannot become main.
- **Upgrades.** Upgrade each server on its own, the main first. The
  Multi-Server page warns while versions differ.
- **Between servers.** Use an `https://` address for a node whenever it has a
  domain: the key list travels over that connection.

---

## 6. Email delivery (optional)

To email invites, configure an SMTP relay. Set the values in
**Settings → Email delivery**, or provide them as environment defaults at install
time:

```
SMTP_HOST       your mail relay host
SMTP_PORT       587 (STARTTLS) or 465 (implicit TLS)
SMTP_SECURE     true for port 465, false otherwise
SMTP_USER       relay username (if required)
SMTP_PASS       relay password (if required)
SMTP_FROM       From address, e.g. "Your VPN <invites@your-domain.example>"
```

Use the **Send test** button to confirm delivery before relying on it. If SMTP is
not configured, operators can still share invites by copying the link or QR code.

---

## 7. Upgrades and backups

- **Upgrades (v0.1.8 and later).** Download the new release and run its
  installer with `--upgrade` and the same mode as the original install, for
  example `sudo bash install/install.sh --mode=A --server-ip=<ip> --insecure-ip
  --upgrade --apply`. It first writes a backup to `/var/backups/archie/`
  (readable by root only), then replaces the program. Your server keys, users,
  certificates, settings and dashboard data are left as they are, so links you
  have already handed out keep working. Expect a short interruption while the
  services restart.
- **There is no automatic roll-back.** If an upgrade goes wrong, restore the
  files from that backup archive and re-run the previous release's installer
  with `--upgrade`.
- **Do not re-run a plain install over a live server.** The installer refuses
  when it finds existing users. `--reinstall` overrides that and **replaces the
  keys and removes every user**. Installers before v0.1.8 did this without
  asking, even with `--upgrade`; do not use them on a server that has users.
- An upgrade keeps your existing Xray, Hysteria2 and WireGuard configuration
  and your web server configuration as they are. In Cloudflare mode you do not
  need to pass the certificate again. Validated: v0.1.6 to v0.1.8 in all three
  modes, and a restore from the backup archive in Direct-TLS mode.
- **Changing mode is not an upgrade.** Moving a server to another mode (for
  example Direct-TLS to Cloudflare) is a **new install**: it creates new server
  keys, **removes every existing user**, and every link or QR code already
  handed out stops working. Users have to be created again and given new
  links. The installer says so before it asks for confirmation, and refuses
  unless `--reinstall` is given. The mode changes that were tested (Direct to
  Cloudflare, Direct-TLS to Cloudflare) were run on servers without users; they
  show that the new mode comes up correctly, not that users survive.
- **Not validated in Cloudflare mode:** a Cloudflare Origin CA certificate and
  the "Full (strict)" SSL setting. The test runs used a self-signed certificate
  with the SSL setting "Full".
- **Backups** of operator state can be exported and restored from the dashboard.

---

## 8. Host support

| Environment | Status |
|-------------|--------|
| Debian / Ubuntu families | Primary. v0.1.8 was validated end to end on fresh Ubuntu 24.04 servers in all three modes (Direct, Direct-TLS, Cloudflare) |
| Enterprise RPM families | Best-effort |
| Local virtual machine | Supported (use Direct mode) |
| Local / bare-metal host | Supported (use Direct mode) |

For automated or cloud provisioning, the installer's unattended flags make it
suitable for first-boot scripts. Where a platform's network firewall is managed
separately, the installer prints the exact set of ports to open.
