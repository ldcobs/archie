import { readStateJson, writeStateJson } from './state-storage';

// Which countries may open an SSH connection to the host. The dashboard only
// stores the choice; the host-side applier (scripts/ssh-geo-allow.py, run from
// the every-minute cron) turns it into firewall rules and writes a status file
// back. VPN ports are never filtered by country.
const STATE_FILE = 'ssh_geo.json';
const STATUS_FILE = 'ssh_geo_status.json';
const MAX_COUNTRIES = 100;

export interface SshGeoState {
  enabled: boolean;
  countries: string[];
  updated_at: string;
}

export interface SshGeoStatus {
  enabled: boolean;
  countries: string[];
  applied_at: string;
  error?: string;
}

const DEFAULT_STATE: SshGeoState = { enabled: false, countries: [], updated_at: '' };

function cleanCountries(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    const code = String(item ?? '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code)) seen.add(code);
  }
  return [...seen].sort().slice(0, MAX_COUNTRIES);
}

export function getSshGeoState(): SshGeoState {
  try {
    const raw = readStateJson<Partial<SshGeoState>>(STATE_FILE);
    if (!raw) {
      // No choice stored here yet: a new install limits SSH to the country it
      // was installed from, and the host reports that setting.
      const host = getSshGeoStatus();
      return host ? { enabled: host.enabled, countries: host.countries, updated_at: '' } : DEFAULT_STATE;
    }
    return {
      enabled: raw.enabled === true,
      countries: cleanCountries(raw.countries),
      updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : '',
    };
  } catch {
    return DEFAULT_STATE;
  }
}

// null = the host applier has never reported, i.e. the feature is not set up on
// this server and saving a choice would have no effect.
export function getSshGeoStatus(): SshGeoStatus | null {
  try {
    const raw = readStateJson<Partial<SshGeoStatus>>(STATUS_FILE);
    if (!raw || typeof raw.applied_at !== 'string') return null;
    return {
      enabled: raw.enabled === true,
      countries: cleanCountries(raw.countries),
      applied_at: raw.applied_at,
      error: typeof raw.error === 'string' && raw.error ? raw.error : undefined,
    };
  } catch {
    return null;
  }
}

export function setSshGeoState(input: { enabled?: unknown; countries?: unknown }): SshGeoState {
  const countries = cleanCountries(input.countries);
  const enabled = input.enabled === true;
  // An enabled filter with no countries would refuse every SSH connection.
  if (enabled && countries.length === 0) {
    throw new Error('Choose at least one country before turning the filter on.');
  }
  const next: SshGeoState = { enabled, countries, updated_at: new Date().toISOString() };
  writeStateJson(STATE_FILE, next);
  return next;
}
