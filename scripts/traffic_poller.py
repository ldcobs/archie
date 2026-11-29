#!/usr/bin/env python3
"""
Polls xray StatsService (gRPC) and accumulates daily per-user traffic.
Writes to __ARCHIE_DATA__/vpn-api-v3/traffic_daily.json (atomic rename).
Started every minute by cron; samples every SAMPLE_SECONDS inside that minute
so the dashboard's online status follows connects and disconnects quickly.
"""
import fcntl, json, os, datetime, struct, subprocess, tempfile, time

STATS_PATH = "__ARCHIE_DATA__/vpn-api-v3/traffic_daily.json"
XRAY_GRPC  = "127.0.0.1:10085"
# Per-user "moved bytes this minute" report, read by the dashboard to decide
# who is online regardless of protocol.
LIVE_PATH  = os.path.join(os.path.dirname(STATS_PATH), "traffic_live.json")
HY_PATH    = os.path.join(os.path.dirname(STATS_PATH), "hysteria_online.json")
SAMPLE_SECONDS = 15
SAMPLES_PER_RUN = 4


def decode_varint(data, pos):
    result, shift = 0, 0
    while True:
        b = data[pos]; pos += 1
        result |= (b & 0x7f) << shift
        if not (b & 0x80):
            break
        shift += 7
    return result, pos


def query_xray_stats(reset=True):
    """Returns {email: {up, down}} in bytes since last reset."""
    import grpc

    payload = b'\x0a\x00'
    if reset:
        payload += b'\x10\x01'

    channel = grpc.insecure_channel(XRAY_GRPC)
    stub = channel.unary_unary(
        '/xray.app.stats.command.StatsService/QueryStats',
        request_serializer=lambda x: x,
        response_deserializer=lambda x: x,
    )
    raw = stub(payload, timeout=5)

    users = {}
    pos = 0
    while pos < len(raw):
        if raw[pos] != 0x0a:
            break
        pos += 1
        entry_len, pos = decode_varint(raw, pos)
        entry = raw[pos:pos + entry_len]; pos += entry_len
        name, value = '', 0
        ep = 0
        while ep < len(entry):
            tag = entry[ep]; ep += 1
            if tag == 0x0a:
                slen, ep = decode_varint(entry, ep)
                name = entry[ep:ep + slen].decode(); ep += slen
            elif tag == 0x10:
                value, ep = decode_varint(entry, ep)
            else:
                break
        if name.startswith('user>>>') and '>>>traffic>>>' in name:
            parts = name.split('>>>')
            email, direction = parts[1], parts[3]
            users.setdefault(email, {'up': 0, 'down': 0})
            if direction == 'uplink':
                users[email]['up'] = value
            elif direction == 'downlink':
                users[email]['down'] = value
    return users


def load():
    try:
        with open(STATS_PATH) as f:
            return json.load(f)
    except Exception:
        return {}


def save(data):
    tmp = STATS_PATH + ".tmp"
    with open(tmp, 'w') as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, STATS_PATH)


def write_live(delta):
    """Record when each user last moved any bytes; never raises."""
    try:
        now = datetime.datetime.now(datetime.timezone.utc)
        stamp = now.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        try:
            with open(LIVE_PATH) as f:
                prev = json.load(f).get("users", {})
        except Exception:
            prev = {}
        users = {}
        for email, d in delta.items():
            moved = d.get('up', 0) + d.get('down', 0)
            last = stamp if moved > 0 else (prev.get(email) or {}).get("last_active")
            users[email] = {"last_active": last, "bytes": moved}
        tmp = LIVE_PATH + ".tmp"
        with open(tmp, 'w') as f:
            json.dump({"updated_at": stamp, "users": users}, f)
        os.chmod(tmp, 0o644)
        os.replace(tmp, LIVE_PATH)
    except Exception:
        pass


def write_hysteria():
    """Open Hysteria2 sessions per user, from the service journal; never raises."""
    if not os.path.exists("/etc/hysteria/config.yaml"):
        return
    try:
        log = subprocess.run(["journalctl", "-u", "hysteria-server", "--since", "-24h", "-o", "cat", "--no-pager"],
                             capture_output=True, text=True, timeout=10).stdout
        sessions = {}
        for line in log.splitlines():
            if "server up and running" in line:
                sessions = {}          # a restart closes every session
                continue
            opened = "client connected" in line
            if not opened and "client disconnected" not in line:
                continue
            brace = line.find("{")
            if brace < 0:
                continue
            try:
                info = json.loads(line[brace:])
            except ValueError:
                continue
            addr, user = str(info.get("addr", "")), str(info.get("id", ""))
            if not addr or not user:
                continue
            if opened:
                sessions[addr] = (user, line.split()[0])
            else:
                sessions.pop(addr, None)
        users = {}
        for user, since in sessions.values():
            item = users.setdefault(user, {"sessions": 0, "since": since})
            item["sessions"] += 1
            item["since"] = max(item["since"], since)
        now = datetime.datetime.now(datetime.timezone.utc)
        stamp = now.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        tmp = HY_PATH + ".tmp"
        with open(tmp, 'w') as f:
            json.dump({"updated_at": stamp, "users": users}, f)
        os.chmod(tmp, 0o644)
        os.replace(tmp, HY_PATH)
    except Exception:
        pass


def main():
    # One instance at a time: a slow run must not overlap the next minute's.
    lock = open("/run/archie-traffic-poller.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return
    started = time.monotonic()
    for i in range(SAMPLES_PER_RUN):
        sample(log_line=(i == 0))
        write_hysteria()
        if i < SAMPLES_PER_RUN - 1:
            time.sleep(max(0, started + (i + 1) * SAMPLE_SECONDS - time.monotonic()))


def sample(log_line):
    delta = query_xray_stats(reset=True)
    if not delta:
        return
    write_live(delta)

    today = datetime.date.today().isoformat()
    data = load()
    day = data.setdefault(today, {})

    for email, d in delta.items():
        entry = day.setdefault(email, {'up': 0, 'down': 0})
        entry['up']   += d.get('up', 0)
        entry['down'] += d.get('down', 0)

    # Keep only last 90 days
    cutoff = (datetime.date.today() - datetime.timedelta(days=90)).isoformat()
    data = {k: v for k, v in data.items() if k >= cutoff}

    save(data)
    total = sum(v.get('up', 0) + v.get('down', 0) for v in delta.values())
    if log_line:
        print(f"{datetime.datetime.now():%Y-%m-%d %H:%M} sampled {len(delta)} users, delta={total/1e6:.1f} MB")


if __name__ == '__main__':
    main()
