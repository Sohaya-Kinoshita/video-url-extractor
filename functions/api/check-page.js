import { bodyJson, fail, json, webUrl } from '../../src/private-storage.js';
import { createExtractionFetch, validatePageUrl } from '../../src/extractor.js';
import { checkPage, pageDetails } from '../../src/explore.js';
import { countUnreachableDays, deleteExploration, findExploration, recordExploration, recordPageCheck } from '../../src/history-storage.js';

const UNREACHABLE_DAYS_LIMIT = 5;

export async function onRequestPost({ request, env }) {
  try {
    const { url } = await bodyJson(request);
    webUrl(url);
    const saved = await findExploration(env.DB, url);
    if (!saved) fail('探索したページの履歴が見つかりません。', 404);

    const budget = createExtractionFetch();
    const { check, page } = await checkPage(validatePageUrl(url), budget, saved.previousCount);
    const unreachableDays = await countUnreachableDays(env.DB, url, check);
    if (unreachableDays) {
      check.unreachableDays = unreachableDays;
      if (!saved.starred) check.message += ` ${unreachableDays}日目です。別々の日に${UNREACHABLE_DAYS_LIMIT}回続くと削除します。`;
    }
    if (unreachableDays >= UNREACHABLE_DAYS_LIMIT && !saved.starred) {
      await deleteExploration(env.DB, url);
      return json({ check, deleted: true });
    }
    let details = {};
    if (page) {
      details = { ...pageDetails(page.html, page.pageUrl, page.results), count: page.results.length };
      // Refresh the entry without counting the check as another search or moving it in the list.
      await recordExploration(env.DB, { ...details, inputUrl: url, pageUrl: page.pageUrl,
        scannedPageCount: Math.max(1, budget.scannedPages), time: saved.latestAt, searches: 0 });
    }
    await recordPageCheck(env.DB, url, check);
    return json({ check, deleted: false, hidden: check.status !== 'available' && !saved.starred, ...details });
  } catch (error) {
    return json({ error: error.status ? error.message : 'ページを確認できませんでした。' }, error.status || 503);
  }
}
