# Archie — Security Testing

What has been checked, how, and what has not. Updated with each release.

These are the maintainers' own checks. They are **not** an independent audit and
**not** a certification. Checks that attack the product are run only on a
disposable test server with test accounts; running servers are only looked at
from outside.

Last updated for **v0.1.17** (December 2026).

---

## 1. What was checked

### Seen from outside (running servers, no sign-in, nothing sent but ordinary requests)

| Factor | Result |
|--------|--------|
| Open ports | Only the ports the product opens answer. |
| Encryption on the web and TLS ports | TLS 1.2 and 1.3 only. No Heartbleed, no insecure renegotiation, no compression. |
| Web port in Cloudflare mode | A visitor that does not come through Cloudflare is refused by the web server. |

### Access without a sign-in (test server)

| Factor | Result |
|--------|--------|
| 60 API routes, each called with a read and a write request, no sign-in | All refused, except the routes that are meant to answer without one: sign-out, session state, first-run setup, invite redemption, node check-in, and the profile and WireGuard links (each needs its own secret token). |
| First-run setup on a server that already has an owner | Refused. |

### Roles (test server)

| Factor | Result |
|--------|--------|
| View-only account, the same 60 routes | Could not change accounts, keys, settings or firewall rules. |

### Setup code for the owner account (new in v0.1.17)

| Factor | Result |
|--------|--------|
| No code, or a wrong code | Refused. |
| Ten wrong codes | Further attempts are refused for 15 minutes. |
| Right code | Owner account created; the code is removed from the server. |
| Second attempt after that | Refused. |
| Code file on the server | Readable by root only. |
| The setup wizard's last page | Shows the code the server holds. |
| The first-run page, in a browser | Asks for the code; a wrong code shows a clear message. |

### Web port for Cloudflare only (new in v0.1.17)

| Factor | Result |
|--------|--------|
| Rule off | A direct visitor is refused by the web server. |
| Rule on, IPv4 | A direct visitor gets no answer at all; allowed addresses get through. |
| Rule on, behind Cloudflare itself | Through Cloudflare the dashboard answers; direct visitors from two machines on the internet get no answer. |
| Switched off, then on again, in the dashboard through Cloudflare | Off: direct visitors get the web server's refusal. On again: accepted, and direct visitors are cut off again within seconds. The session through Cloudflare kept working throughout. |
| Rule on, IPv6 | A stranger gets no answer; a Cloudflare address and a private one get through (checked with a test network on the server, not from the internet). |
| Switching it on the Security page | Reaches the firewall within a minute, both ways. |
| Switching it on from a page not served by Cloudflare | Refused, so you cannot cut yourself off. |
| Switching it off | Asks for confirmation. |
| Upgrade from v0.1.16 | Leaves the rule off. |

### SSH limited to the installing country (new default in v0.1.17)

| Factor | Result |
|--------|--------|
| New install | Rule on, with the country the install was run from. |
| New SSH login from that country | Works. |
| Address from another country | Blocked by the rule (checked with the rule's own lookup, not by a login attempt from abroad). |
| Upgrade from v0.1.16 | Leaves the rule as it was. |

### Install and upgrade

| Factor | Result |
|--------|--------|
| New install, Cloudflare mode | Completed; all of the installer's own checks pass. |
| New install, IP-only mode, through the setup wizard started with the public one-line command | Completed; all checks pass. |
| New install, Let's Encrypt mode | Completed; all checks pass. A real certificate was issued and is accepted by an outside client without warnings. |
| Upgrade from v0.1.16 | Completed; all checks pass; existing security settings unchanged. |
| Installer tests | 276 pass. |

---

## 2. What was not checked

- Sign-in under attack (guessing limits to their end, lock-out, session
  handling): tests in progress; results will be added here.
- Whether profile, invite and WireGuard links can be guessed or reused.
- Broken or hostile input on every form and API route.
- Forged or replayed messages between servers (Multi-Server).
- How each VPN port answers a stranger.
- No outside party has tested Archie.

---

## 3. Reporting a problem

See [SECURITY.md](../../SECURITY.md). Please do not open a public issue for a
vulnerability.
