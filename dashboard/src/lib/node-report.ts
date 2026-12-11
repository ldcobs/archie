import { getDb } from './db';
import { evaluateDevicePolicy } from './devices';
import { getServerHealth } from './health';
import { getActiveIps } from './live-connections';
import type { NodeReport } from './nodes';
import { emailToUuid, listAllClients } from './xray-config';
import { buildUserStats } from './xray-log';

/**
 * This server's own numbers, sent back to the main with every key list: how
 * many keys it carries, how many are online now, its network speed since the
 * previous reading, and what each key used here this month.
 */
export async function nodeReport(): Promise<NodeReport> {
  const users = listAllClients().map(c => c.email);
  let online = 0;
  try {
    const { stats } = await buildUserStats(emailToUuid(), users, (email, ips) => evaluateDevicePolicy(email, ips), getActiveIps());
    online = stats.filter(s => s.status === 'online').length;
  } catch { /* reported as 0 */ }
  const health = getServerHealth();
  // What each key used here this month: the main adds it to its own count, so
  // a traffic limit holds across servers.
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const usage: Record<string, number> = {};
  try {
    const rows = getDb().prepare(
      'SELECT email, COALESCE(SUM(upload + download), 0) AS total FROM traffic_daily WHERE day >= ? GROUP BY email',
    ).all(`${month}-01`) as { email: string; total: number }[];
    for (const row of rows) if (row.total > 0) usage[row.email] = row.total;
  } catch { /* reported as no usage */ }
  return {
    keys: users.length, online,
    rxMbps: health.net_rx_mbps ?? null, txMbps: health.net_tx_mbps ?? null,
    at: now.toISOString(), month, usage,
  };
}
