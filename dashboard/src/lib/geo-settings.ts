// ── Location lookups (per-install, operator-editable, env fallback) ───────────
// Archie asks an outside service (ip-api.com) where an IP address is: for the
// attack map, the country/ISP shown next to connections, and device checks.
// Without a key that service only answers over plain HTTP, so the looked-up
// addresses travel unencrypted. The operator can turn lookups off, or enter a
// paid key, which moves them to HTTPS.
//
// Stored in geo_settings.json in the shared state directory; the API container
// reads the same file. The key is never returned to the browser.

import { readStateJson, writeStateJson } from './state-storage';

const FILE = 'geo_settings.json';
const KEY_RE = /^[A-Za-z0-9]{6,64}$/;

interface StoredGeoSettings {
  enabled?: boolean;
  apiKey?: string;
}

export interface GeoSettings {
  enabled: boolean;
  apiKey: string;       // '' when none
}

export interface RedactedGeoSettings {
  enabled: boolean;
  hasKey: boolean;
  encrypted: boolean;   // lookups go over HTTPS (true only with a key)
}

function envEnabled(): boolean {
  const raw = (process.env.GEO_LOOKUPS ?? 'on').trim().toLowerCase();
  return !['off', 'false', '0', 'no'].includes(raw);
}

function validKey(value: unknown): string {
  return typeof value === 'string' && KEY_RE.test(value.trim()) ? value.trim() : '';
}

function loadStored(): StoredGeoSettings {
  try {
    return readStateJson<StoredGeoSettings>(FILE) ?? {};
  } catch {
    return {};
  }
}

export function loadGeoSettings(): GeoSettings {
  const stored = loadStored();
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : envEnabled(),
    apiKey: validKey(stored.apiKey) || validKey(process.env.GEO_API_KEY),
  };
}

export function redactedGeoSettings(): RedactedGeoSettings {
  const s = loadGeoSettings();
  return { enabled: s.enabled, hasKey: !!s.apiKey, encrypted: !!s.apiKey };
}

export class GeoSettingsError extends Error {}

/** apiKey: undefined keeps the stored key, '' removes it, anything else replaces it. */
export function saveGeoSettings(patch: { enabled?: boolean; apiKey?: string }): void {
  const next: StoredGeoSettings = { ...loadStored() };
  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
  if (patch.apiKey !== undefined) {
    const trimmed = patch.apiKey.trim();
    if (!trimmed) delete next.apiKey;
    else if (!KEY_RE.test(trimmed)) throw new GeoSettingsError('The key may only contain letters and digits.');
    else next.apiKey = trimmed;
  }
  writeStateJson(FILE, next);
}

/** Lookup addresses for the current settings, or null when lookups are off. */
export function geoEndpoints(settings: GeoSettings = loadGeoSettings()): { single: (ip: string, fields: string) => string; batch: string } | null {
  if (!settings.enabled) return null;
  if (settings.apiKey) {
    const key = encodeURIComponent(settings.apiKey);
    return {
      single: (ip, fields) => `https://pro.ip-api.com/json/${ip}?key=${key}&fields=${fields}`,
      batch: `https://pro.ip-api.com/batch?key=${key}`,
    };
  }
  return {
    single: (ip, fields) => `http://ip-api.com/json/${ip}?fields=${fields}`,
    batch: 'http://ip-api.com/batch',
  };
}
