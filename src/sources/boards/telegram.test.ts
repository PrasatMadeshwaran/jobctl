import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTelegramDigest } from './telegram.js';

const NOW = new Date('2026-07-07T12:00:00Z');
const html = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'telegram.html'),
  'utf8'
);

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
