import { Router } from 'express';
import type Database from 'better-sqlite3';
import { safeJsonParse, type Repo } from '../../db/repo.js';
import { localDateISO } from '../../matcher/dates.js';
import { JOB_STATUSES, JUDGE_VERDICTS } from '../../shared/types.js';

/** Query keys buildJobsFilter understands — the export route uses this to tell
 *  "filtered view requested" apart from a bare full-dump backup call. */
export const FILTER_KEYS = ['q', 'status', 'category', 'minScore', 'postedWithin', 'match', 'location', 'verdict'];

/** escape LIKE wildcards so a user search for "100%" or "node_modules" is literal */
const likeArg = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

/**
 * Shared filter→WHERE builder for the list route AND the CSV export, so an
 * export always means "exactly what the UI shows". Filters only — paging and
 * sort are the list route's concern (exports return the FULL filtered set).
 * Filters: q, status (csv|all), category, minScore, postedWithin (days),
 * match (matched|unmatched|all), location, verdict.
 *
 * REFINEMENT-ON-NEW-ONLY: score / recency / matched are triage tools for the
 * untriaged queue — they constrain `status = 'new'` rows only. Anything the
 * user has already triaged (interested/applied/…) ALWAYS shows when its status
 * is selected, so a curated job never silently disappears for being low-score
 * or old. (match=unmatched stays global — it's the hard-filter audit view.)
 */
export function buildJobsFilter(
  query: Record<string, string | undefined>,
  opts: { omitStatus?: boolean } = {}
): {
  where: string[];
  params: unknown[];
} {
  const { q, status = 'new', category, minScore, postedWithin, match = 'matched', location, verdict } = query;

  const where: string[] = ['is_active = 1'];
  const params: unknown[] = [];

    // /api/stats reuses this builder with omitStatus to GROUP BY status itself —
    // every other refinement clause (incl. the matched/score/recency
    // OR-status<>'new' carve-outs) is shared, so pill counts == the list.
    if (opts.omitStatus) {
      // no status clause
    } else if (status === 'all') {
      // explicit "all" means ALL — including dismissed. Least surprise: by the
      // time the user deliberately picks "all" they're investigating, and
      // hiding their own dismissals from an investigation makes jobs "go missing".
    } else if (status) {
      // explicit status (or comma list) — invalid values are dropped
      const list = status.split(',').filter((s) => (JOB_STATUSES as readonly string[]).includes(s));
      if (list.length) {
        where.push(`status IN (${list.map(() => '?').join(',')})`);
        params.push(...list);
      } else {
        // every value was invalid → fall back to the protective default rather
        // than leaking dismissed rows (which a no-filter clause would do)
        where.push(`status != 'dismissed'`);
      }
    } else {
      // missing/empty status (bare API calls) still hides dismissed — the
      // protective default; the UI always sends an explicit value
      where.push(`status != 'dismissed'`);
    }

    // matched: triaged rows bypass (refinement-on-new-only). unmatched/all global.
    if (match === 'unmatched') where.push('is_match = 0');
    else if (match !== 'all') where.push(`(is_match = 1 OR status <> 'new')`);

    if (category) {
      // csv of category values (e.g. "crypto,fintech") → IN clause
      const cats = category.split(',').filter(Boolean);
      if (cats.length === 1) {
        where.push('category = ?');
        params.push(cats[0]);
      } else if (cats.length > 1) {
        where.push(`category IN (${cats.map(() => '?').join(',')})`);
        params.push(...cats);
      }
    }
    // score / recency are "refinement-on-new-only" knobs that only make sense
    // over the matched queue. The unmatched audit view is all-score-0, so
    // applying them would wrongly drop rows (a deep-linked/exported URL can carry
    // both match=unmatched AND a leftover minScore) — skip them there.
    const refine = match !== 'unmatched';
    // Picking "all" is a deliberate "show me everything that clears the bar"
    // investigation, so score/recency apply to EVERY row (no new-only carve-out).
    // Any other selection keeps the carve-out so a curated/triaged job never
    // vanishes for being low-score or old. Both the list route and /api/stats
    // read `status` from the same query here, so the All-pill total stays
    // consistent with what the All list actually shows (WYSIWYG).
    const scoreCarve = status === 'all' ? '' : ` OR status <> 'new'`;
    if (minScore && refine) {
      where.push(`(match_score >= ?${scoreCarve})`);
      params.push(Number(minScore));
    }
    if (postedWithin && refine) {
      // "Recent" = recently posted OR recently discovered by us. The OR matters:
      // an old-but-still-open ATS posting first seen today must show up today
      // (then age out), and undated board jobs must never vanish.
      const cutoff = localDateISO(new Date(Date.now() - Number(postedWithin) * 86_400_000));
      where.push(`((posted_date >= ? OR first_seen >= ?)${scoreCarve})`);
      params.push(cutoff, cutoff);
    }
    if (location) {
      where.push("location LIKE ? ESCAPE '\\'");
      params.push(likeArg(location));
    }
    if (verdict) {
      // explicit verdict filter (csv) — global, like category (not new-only)
      const list = verdict.split(',').filter((v) => (JUDGE_VERDICTS as readonly string[]).includes(v));
      if (list.length) {
        where.push(`llm_verdict IN (${list.map(() => '?').join(',')})`);
        params.push(...list);
      }
    }
    if (q) {
      where.push(
        "(company LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR COALESCE(description,'') LIKE ? ESCAPE '\\')"
      );
      const like = likeArg(q);
      params.push(like, like, like);
    }

  return { where, params };
}

export function jobsRouter(db: Database.Database, repo: Repo): Router {
  const r = Router();

  /** GET /api/jobs — buildJobsFilter + limit/offset paging + total count. */
  r.get('/', (req, res) => {
    const { limit = '200', offset = '0', sort } = req.query as Record<string, string>;
    const { where, params } = buildJobsFilter(req.query as Record<string, string>);

    // sort=date → newest first; sort=verdict → best fit first; default → score
    // derived from the single-source JUDGE_VERDICTS order (best→worst); values are
    // controlled constants, never user input — safe to interpolate.
    const verdictRank = `CASE llm_verdict ${JUDGE_VERDICTS.map((v, i) => `WHEN '${v}' THEN ${i}`).join(' ')} ELSE ${JUDGE_VERDICTS.length} END`;
    const orderBy =
      sort === 'date'
        ? 'COALESCE(posted_date, first_seen) DESC, match_score DESC'
        : sort === 'verdict'
        ? `${verdictRank} ASC, match_score DESC`
        : 'match_score DESC, COALESCE(posted_date, first_seen) DESC';

    // NOTE: the JD body is intentionally NOT selected — the triage list shows no
    // excerpt (use "Open JD"); skipping the 600-char column keeps the 200-row
    // payload lean (smaller fetch + JSON parse).
    const sql = `
      SELECT id, company, title, location, work_mode, salary_text, url, tags,
             category, posted_date, first_seen, source_id, is_match,
             matched_role_ids, match_score, match_reasons, status, user_notes,
             status_updated_at, llm_verdict, llm_summary, llm_reasons, llm_blockers,
             llm_dimensions
      FROM jobs
      WHERE ${where.join(' AND ')}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?`;
    // snapshot filter-only params for COUNT before appending paging ones —
    // slicing them back off later breaks silently if params are ever reordered
    const countParams = [...params];
    params.push(Math.min(Number(limit) || 200, 500), Number(offset) || 0);

    // Measure the DB time so filter-switch lag can be located: a Server-Timing
    // header surfaces it per-request in the browser Network tab (db time vs total
    // round-trip → server query vs network/client render), and anything slow gets
    // logged. (Cheap; no behavior change.)
    const t0 = performance.now();
    // Degrade a corrupt JSON cell to its default rather than 500-ing the whole
    // list (mirrors repo.safeJsonParse — the documented "never throws" invariant).
    const rows = (db.prepare(sql).all(...params) as Record<string, unknown>[]).map((row) => {
      const id = Number(row.id);
      return {
        ...row,
        tags: safeJsonParse<string[]>((row.tags as string) ?? null, [], id, 'tags'),
        matched_role_ids: safeJsonParse<string[]>((row.matched_role_ids as string) ?? null, [], id, 'matched_role_ids'),
        match_reasons: safeJsonParse<unknown>((row.match_reasons as string) ?? null, null, id, 'match_reasons'),
        llm_reasons: safeJsonParse<string[]>((row.llm_reasons as string) ?? null, [], id, 'llm_reasons'),
        llm_blockers: safeJsonParse<string[]>((row.llm_blockers as string) ?? null, [], id, 'llm_blockers'),
        llm_dimensions: safeJsonParse<unknown[]>((row.llm_dimensions as string) ?? null, [], id, 'llm_dimensions'),
      };
    });

    const countSql = `SELECT COUNT(*) AS n FROM jobs WHERE ${where.join(' AND ')}`;
    const { n } = db.prepare(countSql).get(...countParams) as { n: number };

    // Surface DB time per-request in the browser Network tab (silent, useful for
    // spotting a future regression); the noisy slow-query console log was removed
    // once the covering index (schema v4) brought the hot queries to ~3ms.
    res.setHeader('Server-Timing', `db;desc="jobs+count";dur=${(performance.now() - t0).toFixed(1)}`);

    res.json({ jobs: rows, total: n });
  });

  /** PATCH /api/jobs/:id { status?, notes? } */
  r.patch('/:id', (req, res) => {
    const id = Number(req.params.id);
    const { status, notes } = req.body as { status?: string; notes?: string | null };
    if (!repo.findById(id)) return res.status(404).json({ error: 'not found' });
    if (status !== undefined && !(JOB_STATUSES as readonly string[]).includes(status)) {
      return res.status(400).json({ error: `status must be one of ${JOB_STATUSES.join(', ')}` });
    }
    if (status !== undefined) repo.setStatus(id, status as never, notes !== undefined ? notes : undefined);
    else if (notes !== undefined) repo.setNotes(id, notes);
    res.json(repo.findById(id));
  });

  /** POST /api/jobs/bulk { ids: number[], status } — capped at 1000 per call. */
  r.post('/bulk', (req, res) => {
    const { ids, status } = req.body as { ids: number[]; status: string };
    if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || !(JOB_STATUSES as readonly string[]).includes(status)) {
      return res.status(400).json({ error: 'need ids[] (max 1000) and a valid status' });
    }
    // one transaction → all-or-nothing + a single WAL commit for up to 1000 rows.
    // Sum the rows actually changed so the response reflects reality — bad/
    // non-existent ids update nothing and shouldn't inflate the count.
    let updated = 0;
    repo.transaction(() => {
      for (const id of ids) updated += repo.setStatus(Number(id), status as never);
    });
    res.json({ updated });
  });

  return r;
}
