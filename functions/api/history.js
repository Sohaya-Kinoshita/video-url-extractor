import { bodyJson, fail, json, webUrl } from '../../src/private-storage.js';
import { ensureHistoryDetails } from '../../src/history-storage.js';

export async function onRequestGet({ request, env }) {
  try {
    const params = new URL(request.url).searchParams;
    const cursor = params.get('cursor');
    await ensureHistoryDetails(env.DB);
    if (params.get('view') === 'opened') return await readOpenedVideos(env.DB, cursor);
    if (cursor && (!/^\d{1,15}$/.test(cursor) || Number(cursor) < 1)) fail('ページ情報が正しくありません。');
    const conditions = [];
    if (cursor) conditions.push('h.id < ?');
    if (params.get('starred') === '1') conditions.push('f.url IS NOT NULL');
    const statement = env.DB.prepare(`SELECT h.*, f.url AS favorite_url, t.title FROM extraction_history h
      LEFT JOIN analysis_favorites f ON f.url = h.input_url
      LEFT JOIN history_page_titles t ON t.page_url = h.page_url
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY h.id DESC LIMIT 51`);
    const query = cursor ? statement.bind(Number(cursor)) : statement;
    const { results } = await query.all();
    const items = results.slice(0, 50).map((row) => ({ id: row.id, inputUrl: row.input_url, pageUrl: row.page_url, title: row.title || '',
      count: row.result_count, scannedPageCount: row.scanned_page_count, createdAt: row.created_at, starred: !!row.favorite_url }));
    return json({ items, cursor: results.length > 50 ? String(items.at(-1).id) : null });
  } catch (error) {
    return json({ error: error.status ? error.message : '履歴を取得できませんでした。' }, error.status || 503);
  }
}

async function readOpenedVideos(db, cursor) {
  let values;
  if (cursor) {
    try { values = JSON.parse(cursor); } catch { fail('ページ情報が正しくありません。'); }
    if (!Array.isArray(values) || values.length !== 2 || typeof values[0] !== 'string' ||
      !Number.isSafeInteger(values[1]) || values[1] < 1) fail('ページ情報が正しくありません。');
  }

  const statement = db.prepare(`SELECT o.*, t.title AS page_title FROM opened_video_history o
    LEFT JOIN history_page_titles t ON t.page_url = o.source_page
    ${values ? 'WHERE (o.opened_at, o.id) < (?, ?)' : ''}
    ORDER BY o.opened_at DESC, o.id DESC LIMIT 51`);
  const { results } = await (values ? statement.bind(...values) : statement).all();
  const items = results.slice(0, 50).map((row) => ({ id: row.id, url: row.url, title: row.title, kind: row.kind,
    sourcePage: row.source_page, pageTitle: row.page_title || '', openedAt: row.opened_at }));
  const last = items.at(-1);
  return json({ items, cursor: results.length > 50 ? JSON.stringify([last.openedAt, last.id]) : null });
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await bodyJson(request);
    const url = webUrl(body.url);
    const sourcePage = webUrl(body.sourcePage, true);
    const kind = ['embed', 'hls'].includes(body.kind) ? body.kind : 'file';
    const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    await ensureHistoryDetails(env.DB);
    await env.DB.prepare(`INSERT INTO opened_video_history (source_page, url, title, kind, opened_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT (source_page, url) DO UPDATE SET
        title = COALESCE(NULLIF(excluded.title, ''), opened_video_history.title),
        kind = excluded.kind, opened_at = excluded.opened_at
      WHERE excluded.opened_at >= opened_video_history.opened_at`)
      .bind(sourcePage, url, title, kind, new Date().toISOString()).run();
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
    if (!await env.DB.prepare('SELECT id FROM extraction_history WHERE input_url = ? LIMIT 1').bind(url).first()) fail('解析リンクが見つかりません。', 404);
    await env.DB.prepare(starred ? 'INSERT OR IGNORE INTO analysis_favorites (url) VALUES (?)' : 'DELETE FROM analysis_favorites WHERE url = ?').bind(url).run();
    return json({ starred });
  } catch (error) {
    return json({ error: error.status ? error.message : '★を更新できませんでした。' }, error.status || 503);
  }
}
