import { bodyJson, json, webUrl } from '../../src/private-storage.js';
import { checkVideoLink } from '../../src/link-check.js';

export async function onRequestPost({ request, env }) {
  try {
    const { url } = await bodyJson(request);
    webUrl(url);
    const check = await checkVideoLink(url);
    await env.DB.prepare(`UPDATE saved_videos SET link_status = ?, link_http_status = ?, link_message = ?, link_checked_at = ? WHERE url = ?`)
      .bind(check.status, check.httpStatus, check.message, check.checkedAt, url).run();
    return json({ check });
  } catch (error) {
    return json({ error: error.status ? error.message : 'リンクを確認できませんでした。' }, error.status || 503);
  }
}
