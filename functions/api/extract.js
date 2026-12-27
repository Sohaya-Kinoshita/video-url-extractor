import {
  createExtractionFetch,
  extractPageVideos,
  extractLinkedPageUrls,
  extractVideoUrls,
  fetchHtml,
  jsonResponse,
  validatePageUrl,
} from "../../src/extractor.js";
import { bodyJson, fail } from "../../src/private-storage.js";

const LINKED_PAGE_LIMIT = 8;
const PAGE_RETRY_DELAY_MS = 500;
const MAX_IMPORTED_HTML_BYTES = 2 * 1024 * 1024;
const MAX_REQUEST_BYTES = 2 * MAX_IMPORTED_HTML_BYTES + 16 * 1024;

export async function onRequestPost({ request, env }) {
  const budget = createExtractionFetch();
  let includeDiagnostics = false;
  try {
    const body = await bodyJson(request, MAX_REQUEST_BYTES);
    includeDiagnostics = body.diagnostics === true;
    const targetUrl = validatePageUrl(body.url);
    let pageUrl = targetUrl;
    let results;
    if (Object.hasOwn(body, "html")) {
      results = extractImportedPage(body.html, pageUrl);
    } else {
      const page = await fetchInitialPage(targetUrl, budget.fetch);
      pageUrl = page.pageUrl;
      const primaryResults = (await extractPageVideos(page.html, pageUrl, budget.fetch))
        .map((result) => ({ ...result, sourcePage: result.sourcePage || pageUrl }));
      const linkedPageResults = await extractLinkedPageResults(page.html, pageUrl, budget.fetch);
      results = dedupeResults([...primaryResults, ...linkedPageResults]);
    }

    const scannedPageCount = Math.max(1, budget.scannedPages);

    let historySaved = false;
    if (env?.DB) {
      try {
        await env.DB.prepare(`INSERT INTO extraction_history
          (input_url,page_url,result_count,scanned_page_count,created_at) VALUES (?,?,?,?,?)`)
          .bind(targetUrl.href || String(targetUrl), pageUrl, results.length,
            scannedPageCount, new Date().toISOString()).run();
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

function extractImportedPage(html, pageUrl) {
  if (typeof html !== "string" || !/<(?:!doctype\s+html\b|html[\s>])/i.test(html)) {
    fail("元ページをHTML形式で保存して選択してください。");
  }
  if (new TextEncoder().encode(html).byteLength > MAX_IMPORTED_HTML_BYTES) {
    fail("HTMLファイルは2 MBまで読み込めます。", 413);
  }
  return extractVideoUrls(html, pageUrl)
    .filter((result) => result.url !== pageUrl)
    .map((result) => ({ ...result, sourcePage: pageUrl }));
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
