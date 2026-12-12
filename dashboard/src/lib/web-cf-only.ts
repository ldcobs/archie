import { readStateJson, writeStateJson } from './state-storage';

// Whether the web port on the server answers Cloudflare only. The dashboard
// only stores the choice; the host-side applier (scripts/web-cloudflare-only.py,
// run from the every-minute cron) turns it into firewall rules and writes a
// status file back. VPN ports other than the web port are never filtered.
const STATE_FILE = 'web_cf_only.json';
const STATUS_FILE = 'web_cf_only_status.json';

export interface WebCfOnlyState {
  enabled: boolean;
  updated_at: string;
}

export interface WebCfOnlyStatus {
  enabled: boolean;
  applied_at: string;
  error?: string;
}

// null = the dashboard has never stored a choice; the host configuration set
// by the installer is in force and the status file says what that is.
export function getWebCfOnlyState(): WebCfOnlyState | null {
  try {
    const raw = readStateJson<Partial<WebCfOnlyState>>(STATE_FILE);
    if (!raw) return null;
    return {
      enabled: raw.enabled === true,
      updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : '',
    };
  } catch {
    return null;
  }
}

// null = the host applier has never reported, i.e. this server is not a
// Cloudflare install (or predates the feature) and a choice would have no effect.
export function getWebCfOnlyStatus(): WebCfOnlyStatus | null {
  try {
    const raw = readStateJson<Partial<WebCfOnlyStatus>>(STATUS_FILE);
    if (!raw || typeof raw.applied_at !== 'string') return null;
    return {
      enabled: raw.enabled === true,
      applied_at: raw.applied_at,
      error: typeof raw.error === 'string' && raw.error ? raw.error : undefined,
    };
  } catch {
    return null;
  }
}

export function setWebCfOnlyState(enabled: boolean): WebCfOnlyState {
  const next: WebCfOnlyState = { enabled, updated_at: new Date().toISOString() };
  writeStateJson(STATE_FILE, next);
  return next;
}
