'use client';
import useSWR from 'swr';
import { apiUrl } from './api-path';
import { fetchJson } from './fetch-json';

export interface ServerRoleInfo {
  role: 'main' | 'node' | 'single' | 'replaced'; label: string; number: number; main: string;
  blocked?: boolean; quiet?: boolean; lastHeardAt?: string;
  replaced?: { by: string; label: string; at: string } | null;
}

/** What this server is (main, node or the only server). Undefined until known. */
export function useServerRole(): ServerRoleInfo | undefined {
  return useSWR<ServerRoleInfo>(apiUrl('/api/nodes/role'), fetchJson, { refreshInterval: 60_000, revalidateOnFocus: false }).data;
}
