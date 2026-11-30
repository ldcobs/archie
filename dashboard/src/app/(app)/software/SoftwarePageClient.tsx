'use client';

import { useMemo, useState, type CSSProperties } from 'react';
import useSWR from 'swr';
import { apiUrl } from '@/lib/api-path';
import { fetchJson } from '@/lib/fetch-json';
import { useI18n } from '@/lib/i18n';

type Severity = 'critical' | 'high' | 'moderate' | 'low' | 'info';

interface Advisory {
  id: string;
  severity: Severity;
  title: string;
  url: string;
  affected: string;
  fix: string;
  note?: string;
}

interface Component {
  name: string;
  version: string;
  license: string;
  direct: boolean;
  advisories: Advisory[];
}

interface SoftwareResponse {
  product: string;
  version: string;
  advisoriesCheckedOn: string;
  advisorySource: string;
  advisoryCounts: Record<Severity, number>;
  components: Component[];
  runtime: { node: string };
  update?: { status: 'current' | 'behind' | 'unknown' | 'off'; latest: string | null; checkedAt: string | null; url: string };
}

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'moderate', 'low', 'info'];
// The summary always shows these four, zero or not, so a clean result is visible too.
const SUMMARY_SEVERITIES: Severity[] = ['critical', 'high', 'moderate', 'low'];

const SEVERITY_STYLE: Record<Severity, { color: string; background: string; labelKey: string }> = {
  critical: { color: 'var(--red)', background: 'var(--red-dim)', labelKey: 'software.sevCritical' },
  high: { color: 'var(--red)', background: 'var(--red-dim)', labelKey: 'software.sevHigh' },
  moderate: { color: 'var(--amber)', background: 'var(--amber-dim)', labelKey: 'software.sevModerate' },
  low: { color: 'var(--text-dim)', background: 'var(--surface-hover)', labelKey: 'software.sevLow' },
  info: { color: 'var(--text-dim)', background: 'var(--surface-hover)', labelKey: 'software.sevInfo' },
};

const card: CSSProperties = {
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 10,
};

const cell: CSSProperties = {
  padding: '10px 14px',
  borderTop: '1px solid var(--border-subtle)',
  verticalAlign: 'top',
  fontSize: 12.5,
  color: 'var(--text)',
};

const head: CSSProperties = {
  padding: '9px 14px',
  textAlign: 'left',
  fontSize: 10.5,
  fontWeight: 700,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: 'var(--text-faint)',
  whiteSpace: 'nowrap',
};

const mono: CSSProperties = { fontFamily: 'var(--mono, ui-monospace, monospace)', fontSize: 12 };

// Advisory links come from a file built with the release. Open only links to
// the public advisory database; anything else is shown as plain text.
function advisoryHref(url: string): string | null {
  return url.startsWith('https://github.com/advisories/') ? url : null;
}

function SeverityBadge({ severity, count, muted }: { severity: Severity; count?: number; muted?: boolean }) {
  const { t } = useI18n();
  const style = SEVERITY_STYLE[severity];
  return (
    <span style={{
      display: 'inline-block', padding: '2px 8px', borderRadius: 5, fontSize: 10.5, fontWeight: 700,
      color: muted ? 'var(--text-faint)' : style.color,
      background: muted ? 'var(--surface-hover)' : style.background, whiteSpace: 'nowrap',
    }}>
      {count !== undefined ? `${count} ` : ''}{t(style.labelKey)}
    </span>
  );
}

function Tile({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ ...card, padding: '14px 16px', minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-dim)', marginBottom: 8 }}>{label}</div>
      {children}
    </div>
  );
}

function AdvisoryList({ advisories }: { advisories: Advisory[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const limit = 3;
  const shown = open ? advisories : advisories.slice(0, limit);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
      {shown.map((advisory) => {
        const href = advisoryHref(advisory.url);
        return (
          <div key={advisory.id} style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <SeverityBadge severity={advisory.severity} />
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer" style={{ ...mono, color: 'var(--accent)', textDecoration: 'none' }}>
                  {advisory.id}
                </a>
              ) : (
                <span style={mono}>{advisory.id}</span>
              )}
            </div>
            <div style={{ marginTop: 3, color: 'var(--text)', overflowWrap: 'anywhere' }}>{advisory.title}</div>
            <div style={{ marginTop: 2, fontSize: 11.5, color: 'var(--text-dim)', overflowWrap: 'anywhere' }}>
              {t('software.affected')}: <span style={mono}>{advisory.affected}</span>
              {' · '}{t('software.fix')}: {advisory.fix}
            </div>
            {advisory.note && (
              <div style={{ marginTop: 4, fontSize: 12, color: 'var(--text)', overflowWrap: 'anywhere' }}>
                <span style={{ fontWeight: 700 }}>{t('software.assessment')}:</span> {advisory.note}
              </div>
            )}
          </div>
        );
      })}
      {advisories.length > limit && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          style={{
            alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, cursor: 'pointer',
            color: 'var(--accent)', fontSize: 12, fontWeight: 600,
          }}
        >
          {open ? t('software.showFewer') : t('software.showAll', { n: String(advisories.length) })}
        </button>
      )}
    </div>
  );
}

export default function SoftwarePageClient() {
  const { t } = useI18n();
  const { data, error, isLoading } = useSWR<SoftwareResponse>(apiUrl('/api/software'), fetchJson, {
    revalidateOnFocus: false,
  });
  const [onlyAffected, setOnlyAffected] = useState(false);
  const [query, setQuery] = useState('');

  const affected = useMemo(() => (data?.components ?? []).filter((c) => c.advisories.length > 0), [data]);
  const total = useMemo(
    () => SEVERITY_ORDER.reduce((sum, severity) => sum + (data?.advisoryCounts?.[severity] ?? 0), 0),
    [data],
  );
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = (onlyAffected ? affected : data?.components ?? [])
      .filter((c) => !needle || c.name.toLowerCase().includes(needle));
    // Packages with advisories first, then the ones Archie uses directly.
    return [...list].sort((a, b) =>
      Number(b.advisories.length > 0) - Number(a.advisories.length > 0)
      || Number(b.direct) - Number(a.direct)
      || a.name.localeCompare(b.name));
  }, [data, affected, onlyAffected, query]);

  const framework = data?.components.find((c) => c.name === 'next');
  const names = Array.from(new Set(affected.map((c) => c.name)));
  const concerned = names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4}` : '');

  const filterButton = (active: boolean): CSSProperties => ({
    padding: '6px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer', borderRadius: 6,
    border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
    background: active ? 'var(--accent)' : 'var(--surface)',
    color: active ? 'var(--bg)' : 'var(--text-dim)',
  });

  return (
    <div style={{ padding: '20px 24px 32px' }}>
      <div style={{ marginBottom: 16 }}>
        <h1 style={{ fontSize: 22, fontWeight: 800, color: 'var(--text-bright)', margin: 0, marginBottom: 5 }}>
          {t('software.pageTitle')}
        </h1>
        <p style={{ fontSize: 13, color: 'var(--text-dim)', margin: 0, maxWidth: 760 }}>{t('software.pageSubtitle')}</p>
      </div>

      {error && (
        <div style={{ ...card, padding: 16, color: 'var(--red)', fontSize: 13 }}>{t('software.loadError')}</div>
      )}
      {isLoading && !data && (
        <div style={{ padding: 16, color: 'var(--text-faint)', fontSize: 13 }}>Loading…</div>
      )}

      {data && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12, marginBottom: 14 }}>
            <Tile label={t('software.version')}>
              <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--text-bright)', lineHeight: 1 }}>{data.version}</div>
              {data.update && data.update.status !== 'off' && (
                <div style={{ fontSize: 12, marginTop: 8, lineHeight: 1.45 }}>
                  {data.update.status === 'behind' && (
                    <span style={{ color: 'var(--amber, #b7791f)', fontWeight: 700 }}>
                      {t('software.updateBehind').replace('{v}', data.update.latest ?? '')}{' '}
                    </span>
                  )}
                  {data.update.status === 'current' && (
                    <span style={{ color: 'var(--green)', fontWeight: 600 }}>{t('software.updateCurrent')}{' '}</span>
                  )}
                  {data.update.status === 'unknown' && (
                    <span style={{ color: 'var(--text-dim)' }}>{t('software.updateUnknown')}{' '}</span>
                  )}
                  <a href={data.update.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent, #3361c9)' }}>
                    {t('software.updateLink')}
                  </a>
                </div>
              )}
            </Tile>
            <Tile label={t('software.advisories')}>
              {total === 0 && (
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--green)', marginBottom: 7 }}>{t('software.noneKnown')}</div>
              )}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {SUMMARY_SEVERITIES.map((s) => (
                  <SeverityBadge key={s} severity={s} count={data.advisoryCounts?.[s] ?? 0} muted={(data.advisoryCounts?.[s] ?? 0) === 0} />
                ))}
              </div>
              {total > 0 && (
                <div style={{ marginTop: 7, fontSize: 11.5, color: 'var(--text-dim)', overflowWrap: 'anywhere' }}>
                  {t('software.affectedPkgs', { names: concerned })}
                </div>
              )}
            </Tile>
            <Tile label={t('software.components')}>
              <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--text-bright)', lineHeight: 1 }}>{data.components.length}</div>
            </Tile>
            <Tile label={t('software.checkedOn')}>
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-bright)' }}>{data.advisoriesCheckedOn}</div>
              <div style={{ marginTop: 5, fontSize: 11.5, color: 'var(--text-dim)' }}>{data.advisorySource}</div>
            </Tile>
          </div>

          {total > 0 && (
            <div style={{ ...card, padding: '14px 16px', marginBottom: 14, borderLeft: '3px solid var(--amber)' }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-bright)', marginBottom: 6 }}>{t('software.actionTitle')}</div>
              <p style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--text)', margin: 0, maxWidth: 900 }}>{t('software.actionBody')}</p>
            </div>
          )}

          <div style={{ ...card, padding: '14px 16px', marginBottom: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-bright)', marginBottom: 6 }}>{t('software.noteTitle')}</div>
            <p style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--text-dim)', margin: 0, maxWidth: 900 }}>{t('software.noteBody')}</p>
            <p style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--text-dim)', margin: '8px 0 0', maxWidth: 900 }}>{t('software.directHelp')}</p>
            <p style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--text-dim)', margin: '8px 0 0', maxWidth: 900 }}>{t('software.notCovered')}</p>
            <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', marginTop: 12, fontSize: 12.5, color: 'var(--text)' }}>
              <span><span style={{ color: 'var(--text-dim)' }}>{t('software.platform')}:</span> Archie {data.version}</span>
              {framework && (
                <span><span style={{ color: 'var(--text-dim)' }}>{t('software.webFramework')}:</span> Next.js {framework.version}</span>
              )}
              <span><span style={{ color: 'var(--text-dim)' }}>{t('software.runtime')}:</span> Node.js {data.runtime.node.replace(/^v/, '')}</span>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
            <button type="button" style={filterButton(!onlyAffected)} onClick={() => setOnlyAffected(false)}>
              {t('software.filterAll')} ({data.components.length})
            </button>
            <button type="button" style={filterButton(onlyAffected)} onClick={() => setOnlyAffected(true)}>
              {t('software.filterAffected')} ({affected.length})
            </button>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('software.search')}
              aria-label={t('software.search')}
              style={{
                marginLeft: 'auto', padding: '6px 10px', fontSize: 12.5, borderRadius: 6, minWidth: 200,
                border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)',
              }}
            />
          </div>

          <div style={{ ...card, overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
              <thead>
                <tr>
                  <th style={head}>{t('software.colComponent')}</th>
                  <th style={head}>{t('software.colVersion')}</th>
                  <th style={head}>{t('software.colLicense')}</th>
                  <th style={{ ...head, width: '52%' }}>{t('software.colAdvisories')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((component) => (
                  <tr key={`${component.name}@${component.version}`}>
                    <td style={cell}>
                      <span style={{ ...mono, color: 'var(--text-bright)', fontWeight: 600, overflowWrap: 'anywhere' }}>{component.name}</span>
                      {component.direct && (
                        <span title={t('software.directHelp')} style={{
                          marginLeft: 8, padding: '1px 6px', whiteSpace: 'nowrap', borderRadius: 4, fontSize: 10, fontWeight: 700,
                          color: 'var(--accent)', border: '1px solid var(--border)',
                        }}>{t('software.direct')}</span>
                      )}
                    </td>
                    <td style={{ ...cell, ...mono, whiteSpace: 'nowrap' }}>{component.version}</td>
                    <td style={{ ...cell, color: 'var(--text-dim)' }}>{component.license}</td>
                    <td style={cell}>
                      {component.advisories.length === 0
                        ? <span style={{ color: 'var(--text-faint)' }}>{t('software.noneKnown')}</span>
                        : <AdvisoryList advisories={component.advisories} />}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr><td style={{ ...cell, color: 'var(--text-faint)' }} colSpan={4}>{t('software.noMatch')}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
