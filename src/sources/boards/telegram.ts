import * as cheerio from 'cheerio';
import { parsePostedDate } from '../../matcher/dates.js';

export interface TelegramItem {
  company: string;
  title: string;
  url: string;
  postedDate: string | null;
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
      const prev = (a as { previousSibling?: { type?: string; data?: string } }).previousSibling;
      const before = prev && prev.type === 'text' ? String(prev.data ?? '') : '';
      // company = text right before the anchor, stripped of the "• " bullet and
      // the trailing " is hiring" connector. Anchors that don't fit are skipped.
      const match = before.match(/(?:•\s*)?(.+?)\s+is hiring\s*$/i);
      if (!match) return;

      const company = match[1].trim();
      const title = $(a).text().trim();
      const url = ($(a).attr('href') ?? '').trim();
      if (!company || !title || !/^https?:\/\//.test(url) || seen.has(url)) return;

      seen.add(url);
      items.push({ company, title, url, postedDate });
    });
  });

  return items;
}
