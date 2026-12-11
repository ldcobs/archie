'use client';
import useSWR from 'swr';
import { apiUrl } from '@/lib/api-path';
import { fetchJson } from '@/lib/fetch-json';

export interface UpdateNotice { installed: string; status: 'current' | 'behind' | 'unknown' | 'off'; latest: string | null; url: string }

/** The newer release, when one has been published; otherwise null. Asked once per page load. */
export function useUpdateNotice(): UpdateNotice | null {
  const { data } = useSWR<UpdateNotice>(apiUrl('/api/software/update'), fetchJson, {
    revalidateOnFocus: false, revalidateOnReconnect: false, dedupingInterval: 10 * 60_000, shouldRetryOnError: false,
  });
  return data?.status === 'behind' && data.latest ? data : null;
}
