'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { apiUrl } from '@/lib/api-path';
import { fetchJson } from '@/lib/fetch-json';
import { useI18n } from '@/lib/i18n';

interface SshGeoPayload {
  state: { enabled: boolean; countries: string[]; updated_at: string };
  status: { enabled: boolean; countries: string[]; applied_at: string; error?: string } | null;
  viewerCountry: string | null;
}

// ISO 3166-1 alpha-2 codes; names come from the browser (Intl.DisplayNames).
const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
  'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG ' +
  'UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

const mono = (size: number, weight: number, color: string) => ({
  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
  fontSize: size,
  fontWeight: weight,
  color,
});

// Country names in the dashboard language, from the browser's own data.
function regionNamer(lang: string) {
  try {
    const display = new Intl.DisplayNames([lang], { type: 'region' });
    return (code: string) => display.of(code) ?? code;
  } catch {
    return (code: string) => code;
  }
}

function sameList(a: string[], b: string[]) {
  return a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');
}

export default function SshCountryAccess() {
  const { t, lang } = useI18n();
  const url = apiUrl('/api/ssh-geo');
  const { data, mutate } = useSWR<SshGeoPayload>(url, (u: string) => fetchJson<SshGeoPayload>(u), {
    refreshInterval: 10000,
  });

  // Unsaved edits. While null the panel simply shows the saved state.
  const [draft, setDraft] = useState<{ enabled: boolean; countries: string[] } | null>(null);
  // Collapsed by default: the header alone says whether the filter is on.
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const names = regionNamer(lang);

  if (!data) return null;
  const { state, status, viewerCountry } = data;
  const dirty = draft !== null;
  const enabled = draft ? draft.enabled : state.enabled;
  const countries = draft ? draft.countries : state.countries;
  const setEnabled = (value: boolean) => setDraft({ enabled: value, countries });
  const setCountries = (value: string[]) => setDraft({ enabled, countries: value });
  const options = COUNTRY_CODES.filter((c) => !countries.includes(c))
    .map((code) => ({ code, name: names(code) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const applied = !!status && status.enabled === state.enabled
    && (!state.enabled || sameList(status.countries, state.countries))
    && status.applied_at >= state.updated_at;

  const save = async () => {
    setError('');
    if (enabled && countries.length === 0) { setError(t('sshgeo.needOne')); return; }
    if (enabled && viewerCountry && !countries.includes(viewerCountry)
      && !window.confirm(t('sshgeo.selfLockout', { country: names(viewerCountry) }))) return;
    setSaving(true);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, countries }),
      });
      const body = await response.json();
      if (!response.ok) { setError(body?.error ?? t('sshgeo.saveFailed')); return; }
      await mutate(body as SshGeoPayload, false);
      setDraft(null);
    } catch {
      setError(t('sshgeo.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const statusLine = !status ? t('sshgeo.notAvailable')
    : status.error ? `${t('sshgeo.hostError')} ${status.error}`
    : applied
      ? (state.enabled ? t('sshgeo.appliedOn') : t('sshgeo.appliedOff'))
      : t('sshgeo.waiting');
  const statusColor = !status || status.error ? 'var(--warn, #e5a94b)'
    : applied ? 'var(--ok, #4cc38a)' : 'var(--text-dim)';

  return (
    <section style={{ borderRadius: 12, border: '1px solid var(--border-subtle)', background: 'var(--surface)', marginTop: 12 }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        style={{
          display: 'flex', alignItems: 'center', gap: 12, width: '100%', textAlign: 'left',
          padding: '12px 16px', border: 'none', background: 'transparent', cursor: 'pointer',
          borderBottom: open ? '1px solid var(--border-subtle)' : 'none',
        }}
      >
        <span style={{ ...mono(11, 800, 'var(--text-bright)'), letterSpacing: '0.14em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
          {t('sshgeo.title')}
        </span>
        <span
          style={{
            ...mono(12, 700, dirty ? 'var(--text-dim)' : statusColor),
            flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          }}
        >
          {dirty
            ? t('sshgeo.unsaved')
            : state.enabled && applied
              ? `${statusLine} — ${state.countries.map(names).join(', ')}`
              : statusLine}
        </span>
        <span aria-hidden style={{ ...mono(12, 800, 'var(--text-dim)') }}>{open ? '▲' : '▼'}</span>
      </button>
      {open ? (
      <div style={{ padding: 16, display: 'grid', gap: 14 }}>
        <div style={{ ...mono(12, 600, 'var(--text-dim)') }}>{t('sshgeo.subtitle')}</div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', ...mono(13, 700, 'var(--text-bright)') }}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          {t('sshgeo.enable')}
        </label>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', opacity: enabled ? 1 : 0.55 }}>
          {countries.map((code) => (
            <span
              key={code}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 8, padding: '5px 10px', borderRadius: 7,
                border: '1px solid var(--border-subtle)', ...mono(12, 700, 'var(--text-bright)'),
              }}
            >
              {names(code)} ({code})
              <button
                type="button"
                aria-label={t('sshgeo.remove', { country: names(code) })}
                title={t('sshgeo.remove', { country: names(code) })}
                onClick={() => setCountries(countries.filter((c) => c !== code))}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, ...mono(14, 800, 'var(--text-dim)') }}
              >
                ×
              </button>
            </span>
          ))}
          <select
            value=""
            onChange={(e) => {
              if (!e.target.value) return;
              setCountries([...countries, e.target.value].sort());
            }}
            style={{
              padding: '6px 10px', borderRadius: 7, border: '1px solid var(--border-subtle)',
              background: 'var(--surface)', ...mono(12, 700, 'var(--text-bright)'),
            }}
          >
            <option value="">{t('sshgeo.add')}</option>
            {options.map((o) => <option key={o.code} value={o.code}>{o.name} ({o.code})</option>)}
          </select>
        </div>

        {viewerCountry ? (
          <div style={{ ...mono(12, 600, 'var(--text-dim)') }}>
            {t('sshgeo.youAre', { country: `${names(viewerCountry)} (${viewerCountry})` })}
          </div>
        ) : null}

        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={!dirty || saving}
            onClick={save}
            style={{
              padding: '7px 14px', borderRadius: 7, border: '1px solid var(--border-subtle)',
              background: 'var(--surface)', cursor: !dirty || saving ? 'default' : 'pointer',
              opacity: !dirty || saving ? 0.55 : 1, ...mono(12, 800, 'var(--text-bright)'),
            }}
          >
            {saving ? t('sshgeo.saving') : t('sshgeo.save')}
          </button>
          <span style={{ ...mono(12, 700, error ? 'var(--danger, #ef6b5e)' : statusColor) }}>
            {error || (dirty ? t('sshgeo.unsaved') : statusLine)}
          </span>
        </div>
      </div>
      ) : null}
    </section>
  );
}
