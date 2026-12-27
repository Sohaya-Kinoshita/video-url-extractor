import { createExtractionFetch, gofileProblem, jsonResponse, validatePageUrl } from "../../src/extractor.js";
import { explorePage, pageDetails } from "../../src/explore.js";
import { bodyJson, fail } from "../../src/private-storage.js";
import { recordExploration } from "../../src/history-storage.js";

export async function onRequestPost({ request, env }) {
  const budget = createExtractionFetch();
  let includeDiagnostics = false;
  try {
    const body = await bodyJson(request);
    includeDiagnostics = body.diagnostics === true;
    if (Object.hasOwn(body, "html")) fail("ページURLだけを送信してください。");
    const targetUrl = validatePageUrl(body.url);
    const { html, pageUrl, results } = await explorePage(targetUrl, budget);
    const scannedPageCount = Math.max(1, budget.scannedPages);

    let historySaved = false;
    if (env?.DB) {
      try {
        await recordExploration(env.DB, { inputUrl: targetUrl, pageUrl, ...pageDetails(html, pageUrl, results),
          count: results.length, scannedPageCount, time: new Date().toISOString() });
        historySaved = true;
      } catch { /* Extraction results remain usable when history storage is unavailable. */ }
    }
    return jsonResponse({
      historySaved,
      ...(includeDiagnostics ? { diagnostics: budget.diagnostics } : {}),
      warnings: [
        budget.limited && "探索件数の上限に達したため、一部のリンクを省略しました。必要なページのURLで再探索してください。",
        !results.length && gofileProblem(budget.diagnostics),
      ].filter(Boolean),
      pageUrl,
      scannedPageCount,
      count: results.length,
      results,
    });
  } catch (error) {
    return jsonResponse(
      {
        error: error.message || "解析に失敗しました。",
        ...(includeDiagnostics ? { diagnostics: budget.diagnostics } : {}),
      },
      error.status || 500,
    );
  }
}

export async function onRequestGet() {
  return jsonResponse({ error: "POSTでURLを送信してください。" }, 405);
}
