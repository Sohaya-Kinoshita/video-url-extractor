import { bodyJson, fail, json, webUrl } from '../../src/private-storage.js';
import { createExtractionFetch, validatePageUrl } from '../../src/extractor.js';
import { checkPage, pageDetails } from '../../src/explore.js';
import { deleteExploration, findExploration, recordExploration, recordPageCheck } from '../../src/history-storage.js';

export async function onRequestPost({ request, env }) {
  try {
    const { url } = await bodyJson(request);
    webUrl(url);
    const saved = await findExploration(env.DB, url);
    if (!saved) fail('探索したページの履歴が見つかりません。', 404);

    const budget = createExtractionFetch();
    const { check, page } = await checkPage(validatePageUrl(url), budget);
    if (['dead', 'empty'].includes(check.status) && !saved.starred) {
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
    return json({ check, deleted: false, ...details });
  } catch (error) {
    return json({ error: error.status ? error.message : 'ページを確認できませんでした。' }, error.status || 503);
  }
}
