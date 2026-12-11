#!/usr/bin/env bash
# Join this server to a main Archie server as a node, or leave it.
#
#   sudo bash install/node-join.sh <token>     join (token from the main's Servers page)
#   sudo bash install/node-join.sh --leave     stop accepting key lists from the main
#
# A node accepts the main's key list only while its role file exists. Only the
# hash of the token is kept on this server.
set -euo pipefail

CONTAINER="${ARCHIE_DASHBOARD_CONTAINER:-vpn-dashboard-v3}"

if ! docker inspect "$CONTAINER" >/dev/null 2>&1; then
  echo "The dashboard container ($CONTAINER) is not running on this server." >&2
  exit 1
fi

if [ "${1:-}" = "--leave" ]; then
  docker exec "$CONTAINER" node -e '
    const fs = require("fs"), path = require("path");
    const f = path.join(process.env.STATE_DIR || "/app/vpn-api", "node_role.json");
    try { fs.unlinkSync(f); console.log("This server is no longer a node."); }
    catch { console.log("This server was not a node."); }'
  exit 0
fi

token="${1:-}"
if [ -z "$token" ]; then
  read -r -s -p "Join token: " token
  echo
fi
if ! [[ "$token" =~ ^[A-Za-z0-9_-]{40,64}$ ]]; then
  echo "That does not look like a join token." >&2
  exit 1
fi

printf '%s' "$token" | docker exec -i "$CONTAINER" node -e '
  const fs = require("fs"), path = require("path"), crypto = require("crypto");
  let t = "";
  process.stdin.on("data", d => { t += d; }).on("end", () => {
    const f = path.join(process.env.STATE_DIR || "/app/vpn-api", "node_role.json");
    const role = { tokenHash: crypto.createHash("sha256").update(t.trim()).digest("hex"), joinedAt: new Date().toISOString() };
    fs.writeFileSync(f, JSON.stringify(role), { mode: 0o600 });
    console.log("Joined. This server now takes its keys from the main server.");
  });'
