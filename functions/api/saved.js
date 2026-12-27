import { ensureHistoryDetails } from '../../src/history-storage.js';
import { bodyJson, cleanTitle, fail, json, savedItem, saveStatement, video, webUrl } from '../../src/private-storage.js';

const SELECT_SAVED = `SELECT *, (SELECT title FROM saved_video_titles t WHERE t.url = saved_videos.url) AS title
  FROM saved_videos`;

export async function onRequest({ request, env }) {
  try {
    await ensureHistoryDetails(env.DB);
    if (request.method === 'GET') {
      const params = new URL(request.url).searchParams;
      const cursor = params.get('cursor');
      const filter = params.get('starred') === '1' ? 'starred = 1 AND ' : '';
      let statement;
      if (cursor) {
        let values;
        try { values = JSON.parse(cursor); } catch { fail('ページ情報が正しくありません。'); }
        if (!Array.isArray(values) || values.length !== 2 || values.some((v) => typeof v !== 'string')) fail('ページ情報が正しくありません。');
        statement = env.DB.prepare(`${SELECT_SAVED} WHERE ${filter}(saved_at,url) < (?,?) ORDER BY saved_at DESC,url DESC LIMIT 51`).bind(...values);
      } else statement = env.DB.prepare(`${SELECT_SAVED} ${filter ? 'WHERE starred = 1' : ''} ORDER BY saved_at DESC,url DESC LIMIT 51`);
      const { results } = await statement.all();
      const items = results.slice(0, 50).map(savedItem);
      const last = items.at(-1);
      return json({ items, cursor: results.length > 50 ? JSON.stringify([last.savedAt, last.url]) : null });
    }
    if (request.method === 'POST') {
      const body = await bodyJson(request);
      const item = video(body);
      const title = cleanTitle(body.title);
      const statements = [saveStatement(env.DB, item)];
      // Saving again without a title keeps the one already known.
      if (title) {
        statements.push(env.DB.prepare(`INSERT INTO saved_video_titles (url, title) VALUES (?, ?)
          ON CONFLICT (url) DO UPDATE SET title = excluded.title`).bind(item.url, title));
      }
      await env.DB.batch(statements);
      return json({ item: savedItem(await env.DB.prepare(`${SELECT_SAVED} WHERE url = ?`).bind(item.url).first()) });
    }
    if (request.method === 'PATCH') {
      const { url, starred } = await bodyJson(request);
      if (typeof starred !== 'boolean') fail('★の指定が正しくありません。');
      const result = await env.DB.prepare('UPDATE saved_videos SET starred = ? WHERE url = ?').bind(Number(starred), webUrl(url)).run();
      if (!result.meta.changes) fail('保存済み動画が見つかりません。', 404);
      return json({ starred });
    }
    if (request.method === 'DELETE') {
      const { url } = await bodyJson(request);
      await env.DB.batch(['saved_videos', 'saved_video_titles'].map((table) =>
        env.DB.prepare(`DELETE FROM ${table} WHERE url = ?`).bind(webUrl(url))));
      return json({ ok: true });
    }
    return json({ error: '対応していない操作です。' }, 405);
  } catch (error) {
    return json({ error: error.status ? error.message : '保存リストを更新・取得できませんでした。' }, error.status || 503);
  }
}
