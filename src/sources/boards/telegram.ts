import * as cheerio from 'cheerio';
import { parsePostedDate } from '../../matcher/dates.js';
import { detectAts } from '../ats/detect.js';
import type { RawJob } from '../../shared/types.js';
import type { BoardAdapter, ScrapeContext } from '../types.js';
import { loadCompanies, loadProfile } from '../../config/load.js';
import { appendDiscoveredCompanies } from '../../config/discovered.js';

export interface TelegramItem {
  company: string;
  title: string;
  url: string;
  postedDate: string | null;
}

export interface DiscoveredCompany {
  name: string;
  careers_url: string;
  provider: 'greenhouse' | 'lever' | 'ashby';
}

/**
 * Public Telegram channel preview (https://t.me/s/<channel>): a list of posts,
 * each a digest of "• {Company} is hiring <a href=applyUrl>{Title}</a>" lines.
 * Only anchors whose preceding text ends in "… is hiring" are treated as jobs,
 * so category headers and footer/promo links are ignored. No JD is present.
 */
export function parseTelegramDigest(html: string, now: Date): TelegramItem[] {
  const $ = cheerio.load(html);
  const items: TelegramItem[] = [];
  const seen = new Set<string>();

  $('.tgme_widget_message_wrap').each((_, wrap) => {
    const m = $(wrap);
    const datetime = m.find('time').attr('datetime') ?? null;
    const postedDate = datetime ? parsePostedDate(datetime.slice(0, 10), now) : null;

    m.find('.tgme_widget_message_text a').each((__, a) => {
      const prev = a.previousSibling;
      const before = prev && prev.type === 'text' ? String(prev.data ?? '') : '';
      // company = text right before the anchor, stripped of the "• " bullet and
      // the trailing " is hiring" connector. Anchors that don't fit are skipped.
      const match = before.match(/(?:•\s*)?(.+?)\s+is hiring\s*$/i);
      if (!match) return;

      const company = match[1]!.trim();
      const title = $(a).text().trim();
      const url = ($(a).attr('href') ?? '').trim();
      if (!company || !title || !/^https?:\/\//.test(url) || seen.has(url)) return;

      seen.add(url);
      items.push({ company, title, url, postedDate });
    });
  });

  return items;
}

// Only these three providers put the board slug directly in a posting URL, so
// only these can be canonicalized from a channel link (spec constraint 2).
const CANONICAL: Record<DiscoveredCompany['provider'], (slug: string) => string> = {
  greenhouse: (s) => `https://boards.greenhouse.io/${s}`,
  lever: (s) => `https://jobs.lever.co/${s}`,
  ashby: (s) => `https://jobs.ashbyhq.com/${s}`,
};

function canonicalizable(p: string): p is DiscoveredCompany['provider'] {
  return p === 'greenhouse' || p === 'lever' || p === 'ashby';
}

/**
 * From parsed channel items, find ATS companies not already scraped. Reuses the
 * ATS detector; keeps only links whose slug is in the URL (greenhouse/lever/
 * ashby). Dedupes by provider:slug, honors the exclude list.
 */
export function discoverAtsCompanies(
  items: { company: string; url: string }[],
  known: Set<string>,
  excluded: Set<string>,
): DiscoveredCompany[] {
  const out: DiscoveredCompany[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const d = detectAts(it.url);
    if (!d || !canonicalizable(d.provider)) continue;
    const key = `${d.provider}:${d.slug.toLowerCase()}`;
    if (known.has(key) || seen.has(key)) continue;
    if (excluded.has(it.company.toLowerCase())) continue;
    seen.add(key);
    out.push({ name: it.company, careers_url: CANONICAL[d.provider](d.slug), provider: d.provider });
  }
  return out;
}

function itemToRawJob(it: TelegramItem): RawJob {
  return {
    externalId: it.url,
    sourceId: 'telegram',
    company: it.company,
    title: it.title,
    location: null,
    workMode: 'unknown',
    salaryText: null,
    description: null, // digest has no JD — matcher uses the short-JD (title) path
    url: it.url,
    tags: [],
    postedDate: it.postedDate,
  };
}

/** Best-effort: append ATS companies new to the scrape set. Never throws. */
function runDiscovery(items: TelegramItem[], log: (m: string) => void): void {
  try {
    const known = new Set<string>();
    for (const c of loadCompanies()) {
      const d = detectAts(c.careersUrl);
      if (d) known.add(`${d.provider}:${d.slug.toLowerCase()}`);
    }
    const excluded = new Set(loadProfile().companies.exclude.map((n) => n.toLowerCase()));
    const found = discoverAtsCompanies(items, known, excluded);
    const written = appendDiscoveredCompanies(found);
    if (written > 0) log(`  telegram: discovered ${written} new ATS companies (scraped next run)`);
  } catch (e) {
    log(`  telegram: discovery skipped (${(e as Error).message})`);
  }
}

export const telegram: BoardAdapter = {
  id: 'telegram',
  async fetch(ctx: ScrapeContext): Promise<RawJob[]> {
    const channels = (ctx.config.options?.channels as string[] | undefined) ?? [];
    const items: TelegramItem[] = [];
    for (const handle of channels) {
      try {
        const url = `${ctx.config.baseUrl}/s/${handle}`;
        const digestHtml = await ctx.http.getText(url);
        const parsed = parseTelegramDigest(digestHtml, ctx.now);
        ctx.log(`telegram ${handle}: ${parsed.length} jobs`);
        items.push(...parsed);
      } catch (e) {
        ctx.log(`✗ telegram ${handle}: ${(e as Error).message}`);
      }
    }
    runDiscovery(items, ctx.log);
    return items.map(itemToRawJob);
  },
};
