import { bodyJson, fail, json, webUrl } from '../../src/private-storage.js';
import { checkVideoLink } from '../../src/link-check.js';
import { UNREACHABLE_DAYS_LIMIT, deleteOpenedVideo, findOpenedVideo, recordOpenedVideoCheck } from '../../src/history-storage.js';

export async function onRequestPost({ request, env }) {
  try {
    const body = await bodyJson(request);
    const url = webUrl(body.url);
    const sourcePage = webUrl(body.sourcePage, true);
    const video = await findOpenedVideo(env.DB, sourcePage, url);
    if (!video) fail('開いた動画の履歴が見つかりません。', 404);

    const check = await checkVideoLink(url, fetch, { embed: video.kind === 'embed' });
    const unreachableDays = await recordOpenedVideoCheck(env.DB, sourcePage, url, check);
    if (unreachableDays) {
      check.unreachableDays = unreachableDays;
      if (!video.starred) check.message += ` ${unreachableDays}日目です。別々の日に${UNREACHABLE_DAYS_LIMIT}回続くと削除します。`;
    }
    const deleted = unreachableDays >= UNREACHABLE_DAYS_LIMIT && !video.starred;
    if (deleted) await deleteOpenedVideo(env.DB, sourcePage, url);
    return json({ check, deleted, hidden: !deleted && check.status !== 'available' && !video.starred });
  } catch (error) {
    return json({ error: error.status ? error.message : '動画を確認できませんでした。' }, error.status || 503);
  }
}
