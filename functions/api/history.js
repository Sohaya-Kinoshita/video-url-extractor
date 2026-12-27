import { bodyJson, fail, json, webUrl } from '../../src/private-storage.js';
import { deleteExploration, ensureHistoryDetails, inferThumbnailUrl, mergeOlderSignatures } from '../../src/history-storage.js';

export async function onRequestGet({ request, env }) {
  try {
    const params = new URL(request.url).searchParams;
    await ensureHistoryDetails(env.DB);
    return params.get('view') === 'opened'
      ? await readOpenedVideos(env.DB, params)
      : await readExplorations(env.DB, params);
  } catch (error) {
    return json({ error: error.status ? error.message : '履歴を取得できませんでした。' }, error.status || 503);
  }
}

function readCursor(cursor, types) {
  if (!cursor) return null;
  let values;
  try { values = JSON.parse(cursor); } catch { fail('ページ情報が正しくありません。'); }
  if (!Array.isArray(values) || values.length !== types.length || values.some((value, index) =>
    types[index] === 'number' ? !Number.isSafeInteger(value) || value < 0 : typeof value !== 'string')) {
    fail('ページ情報が正しくありません。');
  }
  return values;
}

// Pages whose videos could not be viewed at the last check stay out of the list unless they are starred.
const HIDDEN = "(f.url IS NULL AND c.status IS NOT NULL AND c.status <> 'available')";

async function readExplorations(db, params) {
  const displayOrder = params.get('order') === 'display';
  const values = readCursor(params.get('cursor'), ['string', 'string']);
  const time = displayOrder ? 'h.first_search_at' : 'h.latest_at';
  const direction = displayOrder ? 'ASC' : 'DESC';
  const comparison = displayOrder ? '>' : '<';
  const statement = db.prepare(`WITH records AS (
    SELECT input_url, page_url, result_count, scanned_page_count, created_at AS first_at,
      created_at AS latest_at, 1 AS search_count, '' AS thumbnail_url, id AS record_id, 0 AS aggregated
    FROM extraction_history
    UNION ALL
    SELECT input_url, page_url, result_count, scanned_page_count, first_at, latest_at,
      search_count, thumbnail_url, 0 AS record_id, 1 AS aggregated FROM exploration_totals
  ), ranked AS (
    SELECT *, SUM(search_count) OVER (PARTITION BY input_url) AS total_search_count,
      MIN(first_at) OVER (PARTITION BY input_url) AS first_search_at,
      MAX(thumbnail_url) OVER (PARTITION BY input_url) AS preview,
      ROW_NUMBER() OVER (PARTITION BY input_url ORDER BY latest_at DESC, aggregated DESC, record_id DESC) AS latest_row
    FROM records
  )
  SELECT h.*, f.url AS favorite_url, t.title, c.status AS check_status, c.http_status AS check_http_status,
    c.message AS check_message, c.checked_at, u.days AS unreachable_days FROM ranked h
    LEFT JOIN exploration_unreachable u ON u.input_url = h.input_url
    LEFT JOIN exploration_checks c ON c.input_url = h.input_url
    LEFT JOIN analysis_favorites f ON f.url = h.input_url
    LEFT JOIN history_page_titles t ON t.page_url = h.page_url
    WHERE h.latest_row = 1
      AND ${params.get('starred') === '1' ? 'f.url IS NOT NULL' : params.get('hidden') === '1' ? HIDDEN : `NOT ${HIDDEN}`}
      ${values ? `AND (${time}, h.input_url) ${comparison} (?, ?)` : ''}
    ORDER BY ${time} ${direction}, h.input_url ${direction} LIMIT 51`);
  const { results } = await (values ? statement.bind(...values) : statement).all();
  const items = results.slice(0, 50).map((row) => ({ inputUrl: row.input_url, pageUrl: row.page_url, title: row.title || '',
    count: row.result_count, searchCount: row.total_search_count, thumbnailUrl: row.preview,
    scannedPageCount: row.scanned_page_count, createdAt: row.latest_at, starred: !!row.favorite_url,
    linkCheck: row.check_status ? { status: row.check_status, httpStatus: row.check_http_status,
      message: row.check_message, checkedAt: row.checked_at,
      ...(row.check_status !== 'available' ? { unreachableDays: row.unreachable_days || 1 } : {}) } : null }));
  const last = results[49];
  const { hidden } = await db.prepare(`SELECT COUNT(*) AS hidden FROM exploration_checks c
    LEFT JOIN analysis_favorites f ON f.url = c.input_url
    WHERE ${HIDDEN} AND (EXISTS (SELECT 1 FROM exploration_totals e WHERE e.input_url = c.input_url)
      OR EXISTS (SELECT 1 FROM extraction_history h WHERE h.input_url = c.input_url))`).first();
  return json({ items, hiddenCount: hidden, cursor: results.length > 50 ? JSON.stringify([displayOrder ? last.first_search_at : last.latest_at, last.input_url]) : null });
}

async function readOpenedVideos(db, params) {
  const displayOrder = params.get('order') === 'display';
  const values = readCursor(params.get('cursor'), displayOrder ? ['number', 'number', 'number'] : ['string', 'number']);
  const statement = db.prepare(`WITH videos AS (
    SELECT o.*, t.title AS page_title, COALESCE(d.open_count, 1) AS open_count,
      COALESCE(NULLIF(d.thumbnail_url, ''), s.thumbnail_url, '') AS thumbnail_url, d.display_index,
      COALESCE(d.display_index, 2147483647) AS display_position,
      ${displayOrder ? 'MIN(o.id) OVER (PARTITION BY o.source_page)' : '0'} AS source_order
    FROM opened_video_history o
    LEFT JOIN history_page_titles t ON t.page_url = o.source_page
    LEFT JOIN opened_video_stats d ON d.source_page = o.source_page AND d.url = o.url
    LEFT JOIN saved_videos s ON s.url = o.url
  ) SELECT * FROM videos
    ${values ? (displayOrder ? 'WHERE (source_order, display_position, id) > (?, ?, ?)' : 'WHERE (opened_at, id) < (?, ?)') : ''}
    ORDER BY ${displayOrder ? 'source_order, display_position, id' : 'opened_at DESC, id DESC'} LIMIT 51`);
  const { results } = await (values ? statement.bind(...values) : statement).all();
  const items = results.slice(0, 50).map((row) => ({ id: row.id, url: row.url, title: row.title, kind: row.kind,
    sourcePage: row.source_page, pageTitle: row.page_title || '', openedAt: row.opened_at,
    openCount: row.open_count, thumbnailUrl: row.thumbnail_url || inferThumbnailUrl(row.url), displayIndex: row.display_index }));
  const last = results[49];
  const next = results.length > 50 ? (displayOrder ? [last.source_order, last.display_position, last.id] : [last.opened_at, last.id]) : null;
  return json({ items, cursor: next && JSON.stringify(next) });
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await bodyJson(request);
    const url = webUrl(body.url);
    const sourcePage = webUrl(body.sourcePage, true);
    const thumbnailUrl = webUrl(body.thumbnailUrl, true);
    const displayIndex = Number.isSafeInteger(body.displayIndex) && body.displayIndex >= 0 && body.displayIndex < 2147483647
      ? body.displayIndex : null;
    const kind = ['embed', 'hls'].includes(body.kind) ? body.kind : 'file';
    const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    const openedAt = new Date().toISOString();
    await ensureHistoryDetails(env.DB);
    // A legacy row represents at least one previous open. Preserve that count on upgrade.
    const stats = env.DB.prepare(`INSERT INTO opened_video_stats (source_page, url, open_count, thumbnail_url, display_index)
      VALUES (?, ?, 1 + EXISTS (SELECT 1 FROM opened_video_history WHERE source_page = ? AND url = ?), ?, ?)
      ON CONFLICT (source_page, url) DO UPDATE SET open_count = opened_video_stats.open_count + 1,
        thumbnail_url = COALESCE(NULLIF(excluded.thumbnail_url, ''), opened_video_stats.thumbnail_url),
        display_index = COALESCE(opened_video_stats.display_index, excluded.display_index)`)
      .bind(sourcePage, url, sourcePage, url, thumbnailUrl, displayIndex);
    const opened = env.DB.prepare(`INSERT INTO opened_video_history (source_page, url, title, kind, opened_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT (source_page, url) DO UPDATE SET
        title = COALESCE(NULLIF(excluded.title, ''), opened_video_history.title),
        kind = excluded.kind, opened_at = excluded.opened_at
      WHERE excluded.opened_at >= opened_video_history.opened_at`)
      .bind(sourcePage, url, title, kind, openedAt);
    const merge = await mergeOlderSignatures(env.DB, { sourcePage, url, title });
    await env.DB.batch([stats, opened, ...merge]);
    return json({ ok: true });
  } catch (error) {
    return json({ error: error.status ? error.message : '開いた動画を履歴に保存できませんでした。' }, error.status || 503);
  }
}

export async function onRequestPatch({ request, env }) {
  try {
    const { url, starred } = await bodyJson(request);
    webUrl(url);
    if (typeof starred !== 'boolean') fail('★の指定が正しくありません。');
    await ensureHistoryDetails(env.DB);
    if (!await env.DB.prepare(`SELECT 1 FROM exploration_totals WHERE input_url = ?
      UNION ALL SELECT 1 FROM extraction_history WHERE input_url = ? LIMIT 1`).bind(url, url).first()) {
      fail('解析リンクが見つかりません。', 404);
    }
    await env.DB.prepare(starred ? 'INSERT OR IGNORE INTO analysis_favorites (url) VALUES (?)' : 'DELETE FROM analysis_favorites WHERE url = ?').bind(url).run();
    return json({ starred });
  } catch (error) {
    return json({ error: error.status ? error.message : '★を更新できませんでした。' }, error.status || 503);
  }
}

export async function onRequestDelete({ request, env }) {
  try {
    const body = await bodyJson(request);
    const url = webUrl(body.url);
    if (!['pages', 'opened'].includes(body.view)) fail('削除する履歴の種類が正しくありません。');
    await ensureHistoryDetails(env.DB);
    if (body.view === 'opened') {
      const sourcePage = webUrl(body.sourcePage, true);
      await env.DB.batch([
        env.DB.prepare('DELETE FROM opened_video_stats WHERE source_page = ? AND url = ?').bind(sourcePage, url),
        env.DB.prepare('DELETE FROM opened_video_history WHERE source_page = ? AND url = ?').bind(sourcePage, url),
        env.DB.prepare(`DELETE FROM history_page_titles WHERE page_url = ?
          AND NOT EXISTS (SELECT 1 FROM opened_video_history WHERE source_page = history_page_titles.page_url)
          AND NOT EXISTS (SELECT 1 FROM exploration_totals e WHERE e.page_url = history_page_titles.page_url)
          AND NOT EXISTS (SELECT 1 FROM extraction_history h WHERE h.page_url = history_page_titles.page_url)`).bind(sourcePage),
      ]);
    } else {
      await deleteExploration(env.DB, url);
    }
    return json({ ok: true });
  } catch (error) {
    return json({ error: error.status ? error.message : '履歴を削除できませんでした。' }, error.status || 503);
  }
}
