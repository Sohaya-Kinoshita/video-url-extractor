import {
  createExtractionFetch,
  extractPageVideos,
  extractLinkedPageUrls,
  extractPageMetadata,
  fetchHtml,
  jsonResponse,
  validatePageUrl,
} from "../../src/extractor.js";
import { bodyJson, fail } from "../../src/private-storage.js";
import { inferThumbnailUrl, recordExploration } from "../../src/history-storage.js";

const LINKED_PAGE_LIMIT = 8;
const PAGE_RETRY_DELAY_MS = 500;

export async function onRequestPost({ request, env }) {
  const budget = createExtractionFetch();
  let includeDiagnostics = false;
  try {
    const body = await bodyJson(request);
    includeDiagnostics = body.diagnostics === true;
    if (Object.hasOwn(body, "html")) fail("ページURLだけを送信してください。");
    const targetUrl = validatePageUrl(body.url);
    const { html, pageUrl } = await fetchInitialPage(targetUrl, budget.fetch);
    const primaryResults = (await extractPageVideos(html, pageUrl, budget.fetch))
      .map((result) => ({ ...result, sourcePage: result.sourcePage || pageUrl }));
    const linkedPageResults = await extractLinkedPageResults(html, pageUrl, budget.fetch);
    const results = dedupeResults([...primaryResults, ...linkedPageResults]);
    const scannedPageCount = Math.max(1, budget.scannedPages);

    let historySaved = false;
    if (env?.DB) {
      try {
        const { title, thumbnailUrl } = extractPageMetadata(html, pageUrl);
        await recordExploration(env.DB, { inputUrl: targetUrl, pageUrl, title,
          thumbnailUrl: thumbnailUrl || results.find((result) => result.thumbnailUrl)?.thumbnailUrl
            || results.map((result) => inferThumbnailUrl(result.url)).find(Boolean) || "",
          count: results.length, scannedPageCount, time: new Date().toISOString() });
        historySaved = true;
      } catch { /* Extraction results remain usable when history storage is unavailable. */ }
    }
    return jsonResponse({
      historySaved,
      ...(includeDiagnostics ? { diagnostics: budget.diagnostics } : {}),
      warnings: budget.limited ? ["探索件数の上限に達したため、一部のリンクを省略しました。必要なページのURLで再探索してください。"] : [],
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

async function fetchInitialPage(url, fetchImpl) {
  try {
    return await fetchHtml(url, fetchImpl);
  } catch (error) {
    if (!error.retryable && !isPageTimeout(error)) throw error;
  }

  await new Promise((resolve) => setTimeout(resolve, PAGE_RETRY_DELAY_MS));
  try {
    return await fetchHtml(url, fetchImpl);
  } catch (error) {
    if (!isPageTimeout(error)) throw error;
    const timeout = new Error("取得先ページの応答が時間内に完了しませんでした。少し時間をおいて再探索してください。", { cause: error });
    timeout.status = 504;
    throw timeout;
  }
}

function isPageTimeout(error) {
  // Fetch may report a timeout as AbortError while consuming the response body.
  return error.name === "TimeoutError" || error.name === "AbortError";
}

async function extractLinkedPageResults(html, pageUrl, fetchImpl) {
  const linkedPages = extractLinkedPageUrls(html, pageUrl, LINKED_PAGE_LIMIT);
  const collected = [];
  let scannedPageCount = 0;

  await Promise.all(
    linkedPages.map(async (linkedPageUrl) => {
      try {
        const safeUrl = validatePageUrl(linkedPageUrl);
        const linkedPage = await fetchHtml(safeUrl, fetchImpl);
        scannedPageCount += 1;

        const results = (await extractPageVideos(linkedPage.html, linkedPage.pageUrl, fetchImpl)).map((result) => ({
          ...result,
          source: `${result.source} / リンク先`,
          sourcePage: result.sourcePage || linkedPage.pageUrl,
        }));

        collected.push(...results);
      } catch {
        // Ignore pages that cannot be fetched or parsed.
      }
    }),
  );

  collected.scannedPageCount = scannedPageCount;
  return collected;
}

function dedupeResults(results) {
  const deduped = new Map();

  for (const result of results) {
    if (!deduped.has(result.url)) {
      deduped.set(result.url, result);
      continue;
    }

    const existing = deduped.get(result.url);
    deduped.set(result.url, {
      ...existing,
      ...(!existing.title && result.title ? { title: result.title } : {}),
      ...(!existing.thumbnailUrl && result.thumbnailUrl ? { thumbnailUrl: result.thumbnailUrl } : {}),
    });
  }

  return [...deduped.values()];
}
