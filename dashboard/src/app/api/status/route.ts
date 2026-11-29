import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import { requireApiRole } from '@/lib/auth';
import { listAllClients as listClients } from '@/lib/xray-config';
import { serverConfig } from '@/lib/server-config';
import { loadOnlineSignals, resolveOnline, INBOUND_TAG_RE } from '@/lib/online-status';

export const dynamic = 'force-dynamic';

/**
 * Lightweight status endpoint — returns ONLY online/offline per user.
 * Designed for fast polling (every 5s).
 *
 * The decision itself lives in lib/online-status.ts and is shared with the
 * full stats, so the card and this poll always agree. This route only gathers
 * the inputs: last log line per user, its inbound, and live Reality sockets.
 */

const LOG_ACCESS      = process.env.LOG_ACCESS ?? '/var/log/xray/access.log';
const TAIL_SIZE       = 2_000_000; // keep parity with full stats parser so online mapping does not lag


/**
 * Read recent log: build IP→email mapping AND track last-seen timestamp per email.
 */
function parseRecentLog(): { ipMap: Map<string, string>; lastActivity: Map<string, Date>; lastTag: Map<string, string> } {
  const ipMap       = new Map<string, string>();
  const lastActivity = new Map<string, Date>();
  const lastTag      = new Map<string, string>();

  try {
    const fd   = fs.openSync(LOG_ACCESS, 'r');
    const stat = fs.fstatSync(fd);
    const start = Math.max(0, stat.size - TAIL_SIZE);
    const buf   = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);

    const tsRe    = /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})/;
    const ipRe    = /from (?:tcp:|udp:)?(\d+\.\d+\.\d+\.\d+):/;
    const emailRe = /email: (\S+)/;

    for (const line of buf.toString('utf8').split('\n')) {
      const ipM    = ipRe.exec(line);
      const emailM = emailRe.exec(line);
      if (!ipM || !emailM) continue;

      const email = emailM[1];
      // The host's own address is a self-test from the server, never a user.
      if (serverConfig.serverIp && ipM[1] === serverConfig.serverIp) continue;
      ipMap.set(ipM[1], email);

      // Parse timestamp for last-activity tracking
      const tsM = tsRe.exec(line);
      if (tsM) {
        const ts = new Date(tsM[1].replace(/\//g, '-').replace(' ', 'T') + 'Z');
        const prev = lastActivity.get(email);
        if (!prev || ts >= prev) {
          lastActivity.set(email, ts);
          const tag = INBOUND_TAG_RE.exec(line)?.[1];
          if (tag) lastTag.set(email, tag);
        }
      }
    }
  } catch {
    // Log not available
  }
  return { ipMap, lastActivity, lastTag };
}

export async function GET(req: NextRequest) {
  const auth = requireApiRole(req, 'viewer');
  if ('response' in auth) return auth.response;

  try {
    const now      = Date.now();
    const clients  = listClients();
    const emails   = clients.map(c => c.email);
    const { lastActivity, lastTag } = parseRecentLog();
    const signals = loadOnlineSignals(now);

    const users = emails.map(email => {
      const lastTs    = lastActivity.get(email);
      const { online, via } = resolveOnline(email, lastTs ? lastTs.getTime() : null, lastTag.get(email) ?? null, signals, now);

      return { email, online, via };
    });

    return NextResponse.json(
      { users, ts: now },
      { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', 'Pragma': 'no-cache' } }
    );
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
