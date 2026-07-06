import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import type { DiscoveredCompany } from '../sources/boards/telegram.js';

function profileDir(): string {
  return process.env.PROFILE_DIR ?? join(process.cwd(), 'profile');
}

export function discoveredCompaniesPath(): string {
  return join(profileDir(), 'discovered-companies.yaml');
}

interface StoredCompany { name: string; careers_url: string; provider?: string }

/** Defensive read — a corrupt/missing file degrades to an empty list. */
function readExisting(path: string): StoredCompany[] {
  if (!existsSync(path)) return [];
  try {
    const doc = parse(readFileSync(path, 'utf8')) as { companies?: StoredCompany[] };
    return Array.isArray(doc?.companies)
      ? doc.companies.filter((c) => typeof c?.careers_url === 'string')
      : [];
  } catch {
    return [];
  }
}

/**
 * Append newly-discovered companies to profile/discovered-companies.yaml,
 * deduped by careers_url. Atomic write. Returns the count actually written.
 * Best-effort by contract: callers must not let a throw here fail a scrape.
 */
export function appendDiscoveredCompanies(discovered: DiscoveredCompany[]): number {
  const path = discoveredCompaniesPath();
  const existing = readExisting(path);
  const have = new Set(existing.map((c) => c.careers_url.toLowerCase()));
  const additions = discovered.filter((c) => !have.has(c.careers_url.toLowerCase()));
  if (additions.length === 0) return 0;

  const merged = [...existing, ...additions];
  mkdirSync(profileDir(), { recursive: true });
  const content =
    '# Auto-discovered from Telegram channels. Safe to edit/delete.\n' +
    '# Merged into the `ats` scrape set by loadCompanies().\n' +
    stringify({ companies: merged });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
  return additions.length;
}
