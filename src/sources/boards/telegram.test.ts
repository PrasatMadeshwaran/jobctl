import { describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScrapeContext } from '../types.js';
import { parseTelegramDigest, telegram } from './telegram.js';

// The adapter's best-effort discovery calls the REAL loadCompanies()/loadProfile()
// (module-level PROFILE_DIR/CONFIG_DIR are fixed at import time, so env-var
// sandboxing like discovered.test.ts uses can't retarget them from here without
// a resetModules dance). Mock both config modules so the adapter tests below
// exercise fetch/map/isolation without writing the fixture's fake companies
// (Acme/Globex/Umbrella) into the real profile/discovered-companies.yaml.
vi.mock('../../config/load.js', () => ({
  loadCompanies: () => [],
  loadProfile: () => ({ companies: { exclude: [] } }),
}));
vi.mock('../../config/discovered.js', () => ({
  appendDiscoveredCompanies: () => 0,
}));

const NOW = new Date('2026-07-07T12:00:00Z');
const html = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'telegram.html'),
  'utf8'
);

import { discoverAtsCompanies } from './telegram.js';

describe('parseTelegramDigest', () => {
  const items = parseTelegramDigest(html, NOW);

  test('extracts one item per "Company is hiring [Title]" line', () => {
    expect(items).toHaveLength(4); // Acme, Globex, Initech, Umbrella
    for (const it of items) {
      expect(it.company).toBeTruthy();
      expect(it.title).toBeTruthy();
      expect(it.url).toMatch(/^https?:\/\//);
    }
  });

  test('parses company/title/url correctly', () => {
    const acme = items.find((i) => i.company === 'Acme')!;
    expect(acme.title).toBe('Backend Engineer');
    expect(acme.url).toBe('https://boards.greenhouse.io/acme/jobs/123?gh_jid=123');
    const globex = items.find((i) => i.company === 'Globex')!;
    expect(globex.title).toBe('Senior Java Developer');
  });

  test('date comes from the post time element (yyyy-mm-dd)', () => {
    expect(items.find((i) => i.company === 'Acme')!.postedDate).toBe('2026-07-06');
  });

  test('excludes the footer promo link (not a "is hiring" line)', () => {
    expect(items.some((i) => /cvin\.bio/.test(i.url))).toBe(false);
    expect(items.some((i) => i.title === 'cvin.bio')).toBe(false);
  });
});

describe('discoverAtsCompanies', () => {
  const items = [
    { company: 'Acme', url: 'https://boards.greenhouse.io/acme/jobs/123?gh_jid=123' },
    { company: 'Globex', url: 'https://jobs.lever.co/globex/abc-def-1' },
    { company: 'Umbrella', url: 'https://jobs.ashbyhq.com/umbrella/xyz-987' },
    { company: 'Initech', url: 'https://initech.com/careers/apply?gh_jid=999' }, // hidden slug → skip
    { company: 'Acme', url: 'https://boards.greenhouse.io/acme/jobs/456' },       // dup company → once
  ];

  test('canonicalizes direct ATS links, dedupes, skips hidden-slug links', () => {
    const found = discoverAtsCompanies(items, new Set(), new Set());
    expect(found).toEqual([
      { name: 'Acme', careers_url: 'https://boards.greenhouse.io/acme', provider: 'greenhouse' },
      { name: 'Globex', careers_url: 'https://jobs.lever.co/globex', provider: 'lever' },
      { name: 'Umbrella', careers_url: 'https://jobs.ashbyhq.com/umbrella', provider: 'ashby' },
    ]);
  });

  test('skips companies already known', () => {
    const found = discoverAtsCompanies(items, new Set(['greenhouse:acme']), new Set());
    expect(found.map((c) => c.name)).toEqual(['Globex', 'Umbrella']);
  });

  test('skips excluded company names (case-insensitive)', () => {
    const found = discoverAtsCompanies(items, new Set(), new Set(['globex']));
    expect(found.map((c) => c.name)).toEqual(['Acme', 'Umbrella']);
  });
});

describe('telegram adapter', () => {
  test('fetches each channel and maps items to RawJob', async () => {
    const calls: string[] = [];
    const ctx = {
      http: { getText: async (u: string) => { calls.push(u); return html; } },
      config: { id: 'telegram', label: 'T', kind: 'html', baseUrl: 'https://t.me', options: { channels: ['techjobsdaily'] } },
      log: () => {},
      now: NOW,
    } as unknown as ScrapeContext;

    const jobs = await telegram.fetch(ctx);
    expect(calls).toEqual(['https://t.me/s/techjobsdaily']);
    expect(jobs.length).toBe(4);
    const acme = jobs.find((j) => j.company === 'Acme')!;
    expect(acme.sourceId).toBe('telegram');
    expect(acme.description).toBeNull();
    expect(acme.url).toContain('boards.greenhouse.io/acme');
  });

  test('a bad channel is isolated (others still return)', async () => {
    const ctx = {
      http: { getText: async (u: string) => { if (u.includes('bad')) throw new Error('404'); return html; } },
      config: { id: 'telegram', label: 'T', kind: 'html', baseUrl: 'https://t.me', options: { channels: ['bad', 'techjobsdaily'] } },
      log: () => {},
      now: NOW,
    } as unknown as ScrapeContext;
    const jobs = await telegram.fetch(ctx);
    expect(jobs.length).toBe(4); // only the good channel
  });
});
