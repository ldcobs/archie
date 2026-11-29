import type { UserMetaStore, XrayClient } from './types';

export type KeyAccessReason =
  | 'missing_xray_client'
  | 'missing_dashboard_meta'
  | 'disabled'
  | 'expired';

export type KeyAccessResult =
  | { ok: true; client: XrayClient }
  | { ok: false; reason: KeyAccessReason; message: string; client?: XrayClient };

export function resolveKeyAccess(
  uuid: string,
  clients: XrayClient[],
  metaStore: UserMetaStore,
): KeyAccessResult {
  const client = clients.find(c => c.id === uuid);
  if (!client) {
    return {
      ok: false,
      reason: 'missing_xray_client',
      message: 'Key is not present in Xray config',
    };
  }

  const meta = metaStore[uuid];
  if (!meta) {
    return {
      ok: false,
      reason: 'missing_dashboard_meta',
      message: 'Key is missing dashboard metadata',
      client,
    };
  }

  if (meta.disabled) {
    return {
      ok: false,
      reason: 'disabled',
      message: 'Key is disabled',
      client,
    };
  }

  if (meta.expiresAt && new Date(meta.expiresAt).getTime() < Date.now()) {
    return {
      ok: false,
      reason: 'expired',
      message: 'Key is expired',
      client,
    };
  }

  return { ok: true, client };
}

export function goneKeyResponse(message: string, extra?: Record<string, unknown>) {
  return {
    error: 'key_gone',
    message,
    ...(extra ?? {}),
  };
}
