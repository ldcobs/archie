#!/bin/bash
# The installer rewrites the __ARCHIE_DATA__ placeholder to this install's data
# directory when it stages this script. Do not run this copy directly.
PENDING_VPN="__ARCHIE_DATA__/vpn-api/pending_config.json"
PENDING_VPN_V3="__ARCHIE_DATA__/vpn-api-v3/pending_config.json"
PENDING_FW="__ARCHIE_DATA__/vpn-api/pending_firewall.json"
PENDING_FW_V3="__ARCHIE_DATA__/vpn-api-v3/pending_firewall.json"
LOG="/var/log/vpn-changes.log"

# Ignore legacy v2 config restart requests — v3 is the only allowed Xray restart queue.
if [ -f "$PENDING_VPN" ]; then
    echo "$(date -u +'%Y-%m-%d %H:%M:%S UTC'): Ignored legacy v2 pending config request" >> "$LOG"
    rm -f "$PENDING_VPN"
fi

# Apply v3 VPN config changes.
if [ -f "$PENDING_VPN_V3" ]; then
    REQUEST=$(python3 -c 'import sys; print(sys.stdin.read().replace(chr(10), " ").strip())' < "$PENDING_VPN_V3" 2>/dev/null)
    rm -f "$PENDING_VPN_V3"
    if /usr/local/bin/xray run -test -config /usr/local/etc/xray/config.json >> "$LOG" 2>&1; then
        systemctl restart xray
        echo "$(date -u +'%Y-%m-%d %H:%M:%S UTC'): Restarted xray after v3 config change${REQUEST:+ | $REQUEST}" >> "$LOG"
    else
        echo "$(date -u +'%Y-%m-%d %H:%M:%S UTC'): REFUSED xray restart — config validation failed${REQUEST:+ | $REQUEST}" >> "$LOG"
        if [ -f /usr/local/etc/xray/config.json.bak ]; then
            cp /usr/local/etc/xray/config.json.bak /usr/local/etc/xray/config.json
            echo "$(date -u +'%Y-%m-%d %H:%M:%S UTC'): Restored config from backup" >> "$LOG"
        fi
    fi
fi

# Apply firewall commands (v2 and v3 queues)
if [ -f "$PENDING_FW" ] || [ -f "$PENDING_FW_V3" ]; then
    python3 - << 'PYTHON'
import json, subprocess, os, sys
from datetime import datetime, timezone

QUEUES = [
    ("__ARCHIE_DATA__/vpn-api/pending_firewall.json",
     "__ARCHIE_DATA__/vpn-api/permanent_blocks.json",
     "__ARCHIE_DATA__/vpn-api/device_blocks.json"),
    ("__ARCHIE_DATA__/vpn-api-v3/pending_firewall.json",
     "__ARCHIE_DATA__/vpn-api-v3/permanent_blocks.json",
     "__ARCHIE_DATA__/vpn-api-v3/device_blocks.json"),
]
LOG="/var/log/vpn-changes.log"

def log(msg):
    ts=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    open(LOG,"a").write(f"{ts}: {msg}\n")

for PENDING, BLOCKS, DEVICE_BLOCKS in QUEUES:
    if not os.path.exists(PENDING):
        continue
    try:
        raw=json.load(open(PENDING))
        commands=raw.get("commands") if isinstance(raw,dict) and isinstance(raw.get("commands"),list) else [raw]
        blocks=json.load(open(BLOCKS)) if os.path.exists(BLOCKS) else {"ips":[]}
        device_blocks=json.load(open(DEVICE_BLOCKS)) if os.path.exists(DEVICE_BLOCKS) else {"ips":[]}
        for cmd in commands:
            ip=cmd.get("ip","").strip(); action=cmd.get("action",""); scope=cmd.get("scope","permanent")
            if not ip or action not in ("block","unblock"): continue
            if action=="block":
                subprocess.run(["ufw","deny","from",ip,"to","any"],capture_output=True,text=True)
                if scope=="device":
                    if ip not in device_blocks["ips"]: device_blocks["ips"].append(ip)
                    log(f"Device-policy blocked {ip} for {cmd.get('user','unknown')}")
                else:
                    if ip not in blocks["ips"]: blocks["ips"].append(ip)
                    log(f"Permanently blocked {ip}")
            elif action=="unblock":
                if scope=="device":
                    device_blocks["ips"]=[x for x in device_blocks["ips"] if x!=ip]
                    if ip not in blocks.get("ips",[]) and ip not in device_blocks.get("ips",[]):
                        subprocess.run(["ufw","delete","deny","from",ip,"to","any"],capture_output=True,text=True)
                    log(f"Device-policy unblocked {ip} for {cmd.get('user','unknown')}")
                else:
                    blocks["ips"]=[x for x in blocks["ips"] if x!=ip]
                    if ip not in device_blocks.get("ips",[]):
                        subprocess.run(["ufw","delete","deny","from",ip,"to","any"],capture_output=True,text=True)
                    log(f"Unblocked {ip}")
        json.dump(blocks,open(BLOCKS,"w"))
        json.dump(device_blocks,open(DEVICE_BLOCKS,"w"))
        os.remove(PENDING)
    except Exception as e:
        log(f"Firewall error ({PENDING}): {e}")
PYTHON
fi

# Apply the dashboard's SSH protection thresholds to fail2ban. The Security page
# stores them in security_thresholds.json; without this step they were only
# displayed and the jail kept its own maxretry/findtime.
python3 - << 'PYTHON'
import json, os, shutil, subprocess
from datetime import datetime, timezone

SRC="__ARCHIE_DATA__/vpn-api-v3/security_thresholds.json"
JAIL_DIR="/etc/fail2ban/jail.d"
DST=os.path.join(JAIL_DIR,"zz-archie-thresholds.conf")
LOG="/var/log/vpn-changes.log"

def log(msg):
    ts=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    open(LOG,"a").write(f"{ts}: {msg}\n")

def clamp(value, low, high, default):
    try: return max(low, min(high, int(value)))
    except (TypeError, ValueError): return default

if shutil.which("fail2ban-client") and os.path.isdir(JAIL_DIR) and os.path.exists(SRC):
    try:
        t=json.load(open(SRC))
        maxretry=clamp(t.get("attemptThreshold"),1,50,5)
        findtime=clamp(t.get("attemptWindowMinutes"),1,1440,10)
        bandays=clamp(t.get("tempBanDays"),1,365,7)
        conf=("# Generated from the dashboard Security settings. Do not edit: it is rewritten.\n"
              f"[sshd]\nmaxretry = {maxretry}\nfindtime = {findtime}m\nbantime = {bandays}d\n")
        current=open(DST).read() if os.path.exists(DST) else None
        if current!=conf:
            open(DST+".tmp","w").write(conf); os.replace(DST+".tmp",DST)
            test=subprocess.run(["fail2ban-client","-t"],capture_output=True,text=True)
            if test.returncode!=0:
                # Never leave fail2ban with a config it cannot load.
                if current is None: os.remove(DST)
                else: open(DST,"w").write(current)
                log(f"fail2ban thresholds rejected, reverted: {test.stderr.strip()[:200]}")
            else:
                subprocess.run(["fail2ban-client","reload","sshd"],capture_output=True,text=True)
                log(f"fail2ban sshd thresholds applied: {maxretry} attempts / {findtime}m, ban {bandays}d")
    except Exception as e:
        log(f"fail2ban thresholds error: {e}")
PYTHON

# Apply the dashboard's "SSH access by country" choice, if the optional
# host-side filter is installed. No-op unless the choice changed.
if [ -x "__ARCHIE_DATA__/ssh-geo-allow.py" ]; then
    "__ARCHIE_DATA__/ssh-geo-allow.py" sync >> /var/log/vpn-changes.log 2>&1
fi

# Keep the web port for Cloudflare only, on installs that sit behind it.
# No-op unless the dashboard's choice or Cloudflare's address list changed.
if [ -x "__ARCHIE_DATA__/web-cloudflare-only.py" ]; then
    "__ARCHIE_DATA__/web-cloudflare-only.py" sync >> /var/log/vpn-changes.log 2>&1
fi

# Keep Hysteria2 credentials in step with the VPN users. Hysteria has its own
# user list; without this step a rotated key kept working there under the old
# value and the new one was refused. Every user on the Reality inbound gets
# user:<current key>; the service is restarted only when the list changes.
python3 - << 'PYTHON'
import json, os, re, subprocess
from datetime import datetime, timezone

XRAY="/usr/local/etc/xray/config.json"
HY="/etc/hysteria/config.yaml"
LOG="/var/log/vpn-changes.log"

def log(msg):
    ts=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    open(LOG,"a").write(f"{ts}: {msg}\n")

if os.path.exists(XRAY) and os.path.exists(HY):
    try:
        cfg=json.load(open(XRAY))
        users={}
        for inbound in cfg.get("inbounds",[]):
            if inbound.get("streamSettings",{}).get("security")!="reality": continue
            for c in inbound.get("settings",{}).get("clients",[]):
                name=str(c.get("email","")).split("@")[0]
                if re.fullmatch(r"[A-Za-z0-9._-]+",name) and c.get("id"): users[name]=c["id"]
        text=open(HY).read()
        m=re.search(r"(?m)^(?P<indent>[ \t]+)userpass:[ \t]*\n(?P<body>(?:(?P=indent)[ \t]+\S.*\n?)*)",text)
        if users and m:
            pad=m.group("indent")+"  "
            body="".join(f"{pad}{name}: {users[name]}\n" for name in sorted(users))
            if body!=m.group("body"):
                new=text[:m.start("body")]+body+text[m.end("body"):]
                st=os.stat(HY); tmp=HY+".tmp"
                open(tmp,"w").write(new); os.chmod(tmp,st.st_mode&0o777); os.chown(tmp,st.st_uid,st.st_gid); os.replace(tmp,HY)
                subprocess.run(["systemctl","restart","hysteria-server"],capture_output=True,text=True)
                log(f"hysteria users synced: {', '.join(sorted(users))}")
    except Exception as e:
        log(f"hysteria sync error: {e}")
PYTHON
