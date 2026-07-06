import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync as wf } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendDiscoveredCompanies, discoveredCompaniesPath } from './discovered.js';

let dir: string;
let cfgDir: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jobctl-disc-'));
  process.env.PROFILE_DIR = dir;
});
afterEach(() => {
  delete process.env.PROFILE_DIR;
  rmSync(dir, { recursive: true, force: true });
  if (cfgDir) {
    delete process.env.CONFIG_DIR;
    rmSync(cfgDir, { recursive: true, force: true });
    cfgDir = undefined;
  }
});

describe('appendDiscoveredCompanies', () => {
  test('writes new companies and dedupes by careers_url across calls', () => {
    const n1 = appendDiscoveredCompanies([
      { name: 'Acme', careers_url: 'https://boards.greenhouse.io/acme', provider: 'greenhouse' },
    ]);
    expect(n1).toBe(1);
    // second call: one dup + one new
    const n2 = appendDiscoveredCompanies([
      { name: 'Acme', careers_url: 'https://boards.greenhouse.io/acme', provider: 'greenhouse' },
      { name: 'Globex', careers_url: 'https://jobs.lever.co/globex', provider: 'lever' },
    ]);
    expect(n2).toBe(1);
    const doc = parse(readFileSync(discoveredCompaniesPath(), 'utf8'));
    expect(doc.companies.map((c: { name: string }) => c.name).sort()).toEqual(['Acme', 'Globex']);
  });

  test('no write when nothing new', () => {
    expect(appendDiscoveredCompanies([])).toBe(0);
    expect(existsSync(discoveredCompaniesPath())).toBe(false);
  });
});

describe('loadCompanies merges discovered-companies.yaml', () => {
  test('adds discovered companies not already scraped; honors exclude', async () => {
    // minimal profile + empty registry via env-pointed dirs
    cfgDir = mkdtempSync(join(tmpdir(), 'jobctl-cfg-'));
    process.env.CONFIG_DIR = cfgDir;
    wf(join(cfgDir, 'companies.yaml'), 'companies: []\n');
    wf(
      join(dir, 'profile.yaml'),
      'name: T\nenabled_sources: [ats]\ncompanies:\n  domains: [saas]\n  include: []\n  exclude: [Globex]\n'
    );
    wf(join(dir, 'roles.yaml'), 'roles:\n  - id: r\n    label: R\n    title_keywords: [x]\n    must_have_stack: [y]\n');
    appendDiscoveredCompanies([
      { name: 'Acme', careers_url: 'https://boards.greenhouse.io/acme', provider: 'greenhouse' },
      { name: 'Globex', careers_url: 'https://jobs.lever.co/globex', provider: 'lever' },
    ]);
    // load.ts caches PROFILE_DIR/CONFIG_DIR as module constants at import time
    // (see load.test.ts's freshLoad helper) — force a fresh module instance so
    // this test's env-pointed dirs actually take effect.
    vi.resetModules();
    const { loadCompanies } = await import('./load.js');
    const names = loadCompanies().map((c: { name: string }) => c.name);
    expect(names).toContain('Acme');
    expect(names).not.toContain('Globex'); // excluded
  });
});
