import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { SourceHealth, StudyResult } from '@contracts';
import { ApiError, describeError, toApiError } from './api';
import { fmtNum, fmtP, verdictInfo } from './format';
import { anySample, hasCoinGecko, summarizeSources } from './provenance';
import { formatDay, nearestIndex, orderedRange, secToIso, isoToSec } from './time';

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../contracts/fixtures/${name}.json`, import.meta.url)), 'utf8')) as T;

describe('time', () => {
  it('round-trips ISO and seconds', () => {
    expect(isoToSec('2026-10-29T00:00:00Z')).toBe(1793232000);
    expect(secToIso(1793232000)).toBe('2026-10-29T00:00:00Z');
    expect(formatDay('2026-10-29T14:31:00Z')).toBe('29 Oct 2026');
  });
  it('finds the nearest index', () => {
    const a = [10, 20, 30];
    expect(nearestIndex(a, 0)).toBe(0);
    expect(nearestIndex(a, 24)).toBe(1);
    expect(nearestIndex(a, 26)).toBe(2);
    expect(nearestIndex(a, 99)).toBe(2);
    expect(nearestIndex([], 5)).toBe(-1);
    expect(orderedRange(5, 2)).toEqual({ from: 2, to: 5 });
  });
});

describe('format', () => {
  it('uses a true minus sign and caps tiny p values', () => {
    expect(fmtNum(-3.293)).toBe('−3.29');
    expect(fmtNum(null)).toBe('—');
    expect(fmtP(0.0004)).toBe('< 0.001');
    expect(fmtP(0.031)).toBe('0.031');
    expect(verdictInfo('weak')?.tone).toBe('warn');
    expect(verdictInfo(null)).toBeNull();
  });
});

describe('api errors', () => {
  it('reads the contract error shape and FastAPI detail', () => {
    const a = toApiError(422, { error: { code: 'insufficient_data', message: 'need 30' } }, '/studies/run');
    expect(a.code).toBe('insufficient_data');
    const b = toApiError(404, { detail: { code: 'no_fixture', message: 'study_x' } }, '/studies/run');
    expect(b).toBeInstanceOf(ApiError);
    expect(describeError(b)).toBe('/studies/run returned 404 (no_fixture): study_x');
    expect(toApiError(404, { detail: 'Not Found' }, '/series').message).toBe('Not Found');
  });
});

describe('provenance (UI-02)', () => {
  it('flags sample data and CoinGecko sources', () => {
    const wg = fixture<StudyResult>('study_weekend_gap');
    expect(anySample(wg.provenance)).toBe(true);
    expect(hasCoinGecko(wg.provenance)).toBe(true);
    expect(hasCoinGecko(fixture<StudyResult>('study_granger').provenance)).toBe(false);
  });
  it('summarises source health', () => {
    const s = summarizeSources(fixture<SourceHealth[]>('sources'));
    expect(s).toMatchObject({ live: 3, total: 3, tone: 'live', label: '3 sources live' });
    const mixed = summarizeSources([
      { source: 'fred', status: 'live', lastSuccess: null, freshnessSeconds: null, usagePct: null, feeds: [] },
      { source: 'nyfed', status: 'degraded', lastSuccess: null, freshnessSeconds: null, usagePct: null, feeds: [] },
      { source: 'treasury', status: 'not_connected', lastSuccess: null, freshnessSeconds: null, usagePct: null, feeds: [] },
    ]);
    expect(mixed).toMatchObject({ live: 1, total: 2, tone: 'degraded', label: '1 of 2 sources live' });
  });
});
