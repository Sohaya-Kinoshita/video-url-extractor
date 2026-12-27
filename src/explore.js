import {
  extractLinkedPageUrls,
  extractPageMetadata,
  extractPageVideos,
  fetchHtml,
  gofileProblem,
  validatePageUrl,
} from "./extractor.js";
import { inferThumbnailUrl } from "./history-storage.js";
import { checkVideoLink } from "./link-check.js";

const LINKED_PAGE_LIMIT = 8;
const PAGE_RETRY_DELAY_MS = 500;
const VIDEO_CHECK_LIMIT = 5;
const PROVIDER_INFO_RE = /\/(?:getInfo|api\.php)$/;

export async function explorePage(targetUrl, budget) {
  const { html, pageUrl } = await fetchInitialPage(targetUrl, budget.fetch);
  const primaryResults = titleOnlyVideo(await extractPageVideos(html, pageUrl, budget.fetch), html, pageUrl)
    .map((result) => ({ ...result, sourcePage: result.sourcePage || pageUrl }));
  const primaryRequests = budget.diagnostics.length;
  const linkedPageResults = await extractLinkedPageResults(html, pageUrl, budget.fetch);
  return { html, pageUrl, primaryRequests, results: dedupeResults([...primaryResults, ...linkedPageResults]) };
}

// The title of a page names its video only when there is exactly one.
function titleOnlyVideo(results, html, pageUrl) {
  if (results.length !== 1 || results[0].title) return results;
  const { title } = extractPageMetadata(html, pageUrl);
  const host = new URL(pageUrl).hostname;
  return title && title.toLowerCase() !== host ? [{ ...results[0], title }] : results;
}

export function pageDetails(html, pageUrl, results) {
  const { title, thumbnailUrl } = extractPageMetadata(html, pageUrl);
  return { title, thumbnailUrl: thumbnailUrl || results.find((result) => result.thumbnailUrl)?.thumbnailUrl
    || results.map((result) => inferThumbnailUrl(result.url)).find(Boolean) || "" };
}

// "dead" and "empty" are confirmed answers; anything that could be a temporary failure is "unknown".
export async function checkPage(targetUrl, budget, previousCount = 0) {
  const result = (status, message, httpStatus = null) => ({ status, message, httpStatus, checkedAt: new Date().toISOString() });
  let page;
  try {
    page = await explorePage(targetUrl, budget);
  } catch (error) {
    if ([404, 410].includes(error.httpStatus)) return { check: result("dead", "ページが見つかりません。", error.httpStatus) };
    return { check: result("unknown", error.status ? error.message : "通信に失敗しました。時間をおいて再確認してください。", error.httpStatus) };
  }
  const { results } = page;
  if (!results.length) {
    const provider = budget.diagnostics.find((item) => PROVIDER_INFO_RE.test(item.path));
    if ([404, 410].includes(provider?.status)) return { check: result("empty", `提供元で動画が見つかりません（HTTP ${provider.status}）。`) };
    const problem = gofileProblem(budget.diagnostics);
    if (problem) return { check: result("unknown", problem) };
    // Videos that used to be here may only have become unreadable, unless the provider says the link is gone.
    if (previousCount > 0 && !budget.diagnostics.some((item) => item.providerCode !== undefined)) {
      return { check: result("unknown", `以前は動画がありましたが、今回は読み取れませんでした。${providerFailure(provider)}`) };
    }
    return { check: isConclusive(page, budget) ? result("empty", "動画が1つも見つかりませんでした。")
      : result("unknown", `一部の取得に失敗したため、動画の有無を確認できません。${providerCodes(budget)}`) };
  }
  if (results.length <= VIDEO_CHECK_LIMIT && results.every((item) => item.kind !== "embed")) {
    const checks = await Promise.all(results.map((item) => checkVideoLink(item.url, budget.fetch)));
    if (checks.every((check) => check.status === "dead")) {
      // A path found in script text may be a file name whose real location the player works out later.
      if (results.some((item) => item.source.startsWith("HTML text scan") || item.source.startsWith("Page JSON"))) {
        return { check: result("unknown", "動画の場所を特定できないため、リンク切れか確認できません。") };
      }
      return { check: result("empty", "ページ内の動画がすべてリンク切れです。") };
    }
  }
  return { check: result("available", `動画を${results.length}件確認しました。`), page };
}

function providerFailure(provider) {
  if (!provider) return "";
  return `提供元の応答: ${provider.error ? "通信失敗" : `HTTP ${provider.status}`}。`;
}

function providerCodes({ diagnostics }) {
  const codes = diagnostics.filter((item) => item.providerCode !== undefined).map((item) => item.providerCode);
  return codes.length ? `（提供元の応答コード: ${codes.join(", ")}）` : "";
}

function isConclusive({ pageUrl, primaryRequests }, budget) {
  if (budget.limited) return false;
  const host = new URL(pageUrl).hostname;
  // Gofile also answers successfully for protected folders.
  if (/^(www\.)?gofile\.io$/.test(host) && !budget.diagnostics.some((item) => [404, 410].includes(item.status))) return false;
  return budget.diagnostics.every((item, index) => {
    // Unrelated sites linked from the page do not decide whether it still has videos.
    if (index >= primaryRequests && item.host !== host) return true;
    if (item.error || (item.status >= 400 && ![404, 410].includes(item.status))) return false;
    // The provider API reports its own failures inside an HTTP 200 response.
    if (item.status === 200 && /\/(?:getInfo|list_by_links_page|api\.php)$/.test(item.path)) {
      // Ten-digit codes are its answers about the link itself; short ones are system errors.
      // A known link without a readable video may mean the response format changed.
      return (item.providerCode === 0 && !item.hasInfo) || item.providerCode >= 1e9;
    }
    return true;
  });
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

        const videos = await extractPageVideos(linkedPage.html, linkedPage.pageUrl, fetchImpl);
        const results = titleOnlyVideo(videos, linkedPage.html, linkedPage.pageUrl).map((result) => ({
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
