import { bodyJson, fail, json, webUrl } from '../../src/private-storage.js';

export async function onRequestGet({ request, env }) {
  try {
    const params = new URL(request.url).searchParams;
    const cursor = params.get('cursor');
    if (cursor && (!/^\d{1,15}$/.test(cursor) || Number(cursor) < 1)) fail('ページ情報が正しくありません。');
    const conditions = [];
    if (cursor) conditions.push('h.id < ?');
    if (params.get('starred') === '1') conditions.push('f.url IS NOT NULL');
    const statement = env.DB.prepare(`SELECT h.*, f.url AS favorite_url FROM extraction_history h
      LEFT JOIN analysis_favorites f ON f.url = h.input_url
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY h.id DESC LIMIT 51`);
    const query = cursor ? statement.bind(Number(cursor)) : statement;
    const { results } = await query.all();
    const items = results.slice(0, 50).map((row) => ({ id: row.id, inputUrl: row.input_url, pageUrl: row.page_url,
      count: row.result_count, scannedPageCount: row.scanned_page_count, createdAt: row.created_at, starred: !!row.favorite_url }));
    return json({ items, cursor: results.length > 50 ? String(items.at(-1).id) : null });
  } catch (error) {
    return json({ error: error.status ? error.message : '履歴を取得できませんでした。' }, error.status || 503);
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
