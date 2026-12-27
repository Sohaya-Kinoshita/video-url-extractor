const form = document.querySelector("#extract-form");
const urlInput = document.querySelector("#page-url");
const pasteButton = document.querySelector("#paste-button");
const submitButton = document.querySelector("#submit-button");
const statusEl = document.querySelector("#status");
const resultsEl = document.querySelector("#results");
const countEl = document.querySelector("#result-count");
const htmlFallback = document.querySelector("#html-fallback");
const htmlSourceLink = document.querySelector("#html-source-link");
const htmlFileInput = document.querySelector("#html-file");
const maxHtmlFileBytes = 2 * 1024 * 1024;
let currentResults = [];
window.videoActions.bulkCheck(document.querySelector('#check-results'), resultsEl);

restoreTemporaryExtraction();
const requestedUrl = new URLSearchParams(location.search).get("url");
if (requestedUrl) {
  urlInput.value = requestedUrl;
  setStatus("履歴のURLを入力しました。「探索」で再取得できます。");
}

pasteButton.addEventListener("click", async () => {
  let text;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    if (!submitButton.disabled) setStatus("ブラウザの権限によりペーストできませんでした。", true);
    return;
  }
  await pasteUrl(text);
});

urlInput.addEventListener("paste", (event) => {
  const text = event.clipboardData?.getData("text/plain");
  if (text === undefined) return;
  event.preventDefault();
  return pasteUrl(text);
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  return extract();
});

urlInput.addEventListener("input", () => { htmlFallback.hidden = true; });

htmlFileInput.addEventListener("change", () => {
  const file = htmlFileInput.files[0];
  htmlFileInput.value = "";
  if (file && !htmlFallback.hidden) return extract(file);
});

function pasteUrl(text) {
  if (submitButton.disabled) return;
  const url = text.trim();
  if (/[\r\n]/.test(url)) {
    setStatus("URLを1件ずつ貼り付けてください。", true);
    return;
  }
  urlInput.value = url;
  urlInput.focus();
  return extract();
}

async function extract(htmlFile) {
  if (submitButton.disabled) return;

  const url = urlInput.value.trim();
  if (!/^https?:\/\//i.test(url) || !urlInput.validity.valid) {
    setStatus("http または https のURLを入力してください。", true);
    return;
  }
  if (htmlFile?.size > maxHtmlFileBytes) {
    setStatus("HTMLファイルは2 MBまで読み込めます。", true);
    return;
  }

  htmlFallback.hidden = true;
  setLoading(true);
  setStatus(htmlFile ? "保存したHTMLを解析しています..." : "ページを取得して解析しています...");
  renderResults([]);

  try {
    const payload = await window.videoUrlStorage.api("/api/extract", {
      method: "POST",
      body: htmlFile ? { url, html: await htmlFile.text() } : { url },
    });

    const results = payload.results || [];
    renderResults(results);
    window.videoUrlStorage.saveTemporaryExtraction({
      inputUrl: url,
      pageUrl: payload.pageUrl,
      results,
      scannedPageCount: payload.scannedPageCount || 1,
      savedAt: new Date().toISOString(),
    });
    setStatus(buildExtractedMessage(payload.pageUrl, payload.scannedPageCount || 1));
    if (payload.warnings?.length) setStatus(`${statusEl.textContent} ${payload.warnings.join(" ")}`);
    if (!payload.historySaved) setStatus(`${statusEl.textContent} 履歴の保存に失敗しました。`, true);
  } catch (error) {
    renderResults([]);
    setStatus(error.message || "解析に失敗しました。", true);
    if (htmlFile || error.status === 502 || error.status === 504) {
      htmlSourceLink.href = url;
      htmlFallback.hidden = false;
    }
  } finally {
    setLoading(false);
  }
}

function renderResults(results) {
  currentResults = results;
  const visibleResults = results.filter((item) => item.linkCheck?.status !== "dead");
  updateResultCount(results.length, visibleResults.length);
  resultsEl.innerHTML = "";

  if (!visibleResults.length) {
    resultsEl.className = "results empty";
    const empty = document.createElement("p");
    empty.textContent = results.length ? 'リンク切れの動画をすべて非表示にしました。' : "動画URLはまだ検出されていません。";
    resultsEl.appendChild(empty);
    return;
  }

  resultsEl.className = "results";

  for (const item of visibleResults) {
    const row = document.createElement("article");
    row.className = "result-item";

    if (item.thumbnailUrl) {
      row.appendChild(createThumbnail(item.thumbnailUrl));
    } else {
      row.classList.add("result-item--without-thumbnail");
    }

    const content = document.createElement("div");
    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (title) {
      const titleText = document.createElement("h3");
      titleText.className = "result-title";
      titleText.textContent = title;
      content.append(titleText);
    }

    const urlText = document.createElement("span");
    urlText.className = "url-text";
    urlText.textContent = formatUrlForDisplay(item.url);
    urlText.title = item.url;

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.append(createBadge(item.kind), createBadge(item.source));
    if (item.sourcePage) meta.append(createBadge(new URL(item.sourcePage).hostname));

    content.append(urlText, meta);

    const actions = document.createElement("div");
    actions.className = "action-group";
    const checkButton = window.videoActions.linkControls(item, meta, (check) => {
      if (currentResults !== results) return;
      if (check.status === 'dead') {
        row.remove();
        updateResultCount(results.length, resultsEl.childElementCount);
        if (!resultsEl.childElementCount) {
          resultsEl.className = 'results empty';
          const empty = document.createElement('p');
          empty.textContent = 'リンク切れの動画をすべて非表示にしました。';
          resultsEl.appendChild(empty);
        }
      }
      try {
        const temporary = window.videoUrlStorage.readTemporaryExtraction();
        if (temporary) window.videoUrlStorage.saveTemporaryExtraction({ ...temporary, results });
      } catch { /* Link visibility remains usable if temporary storage is full. */ }
    });

    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.className = "open-button";
    openButton.textContent = item.kind === "hls" ? "MP4" : "再生";
    openButton.addEventListener("click", () => {
      window.videoUrlStorage.openUrl(item.url);
    });

    const rememberButton = document.createElement("button");
    rememberButton.type = "button";
    rememberButton.className = "remember-button";
    rememberButton.textContent = "記憶";
    rememberButton.addEventListener("click", async () => {
      rememberButton.disabled = true;
      try {
        await window.videoUrlStorage.saveVideoUrl(item);
        flashButton(rememberButton, "記憶済み", "記憶");
      } catch (error) { setStatus(error.message, true); }
      finally { rememberButton.disabled = false; }
    });

    const saveButton = document.createElement("button");
    saveButton.type = "button";
    saveButton.className = "save-button";
    saveButton.textContent = item.kind === "hls" ? "再生" : "保存";
    if (item.kind === "hls") saveButton.title = "変換せず元の形式で再生";
    saveButton.addEventListener("click", () => {
      if (item.kind === "hls") {
        window.videoUrlStorage.openOriginalUrl(item.url);
        return;
      }
      window.videoUrlStorage.downloadUrl(item.url);
      flashButton(saveButton, "開始", "保存");
    });

    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "copy-button";
    copyButton.textContent = "コピー";
    copyButton.addEventListener("click", async () => {
      await navigator.clipboard.writeText(item.url);
      flashButton(copyButton, "完了", "コピー");
    });

    if (item.kind === "hls") {
      actions.append(saveButton, openButton, rememberButton, copyButton);
    } else {
      actions.append(openButton, saveButton, rememberButton, copyButton);
    }
    actions.append(checkButton);
    row.append(content, actions);
    resultsEl.appendChild(row);
  }
}

function updateResultCount(totalCount, visibleCount) {
  const hiddenCount = totalCount - visibleCount;
  countEl.textContent = `${visibleCount}件${hiddenCount ? `（リンク切れ${hiddenCount}件を非表示）` : ''}`;
}

function createThumbnail(src) {
  const thumbnail = document.createElement("img");
  thumbnail.className = "thumbnail";
  thumbnail.alt = "";
  thumbnail.loading = "lazy";

  const applyOrientation = () => {
    thumbnail.classList.toggle(
      "thumbnail--portrait",
      thumbnail.naturalHeight > thumbnail.naturalWidth,
    );
  };

  thumbnail.addEventListener("load", applyOrientation, { once: true });
  thumbnail.src = src;
  if (thumbnail.complete && thumbnail.naturalWidth) applyOrientation();

  return thumbnail;
}

function createBadge(text) {
  const badge = document.createElement("span");
  badge.className = "badge";
  badge.textContent = text;
  return badge;
}

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function setLoading(isLoading) {
  submitButton.disabled = isLoading;
  pasteButton.disabled = isLoading;
  urlInput.readOnly = isLoading;
  submitButton.textContent = isLoading ? "探索中..." : "探索";
}

function flashButton(button, doneText, originalText) {
  button.textContent = doneText;
  setTimeout(() => {
    button.textContent = originalText;
  }, 1200);
}

function restoreTemporaryExtraction() {
  const temporaryExtraction = window.videoUrlStorage.readTemporaryExtraction();
  if (!temporaryExtraction?.results?.length) {
    return;
  }

  urlInput.value = temporaryExtraction.inputUrl || "";
  renderResults(temporaryExtraction.results);
  setStatus(
    buildExtractedMessage(
      temporaryExtraction.pageUrl || temporaryExtraction.inputUrl || "前回のURL",
      temporaryExtraction.scannedPageCount || 1,
    ),
  );
}

function buildExtractedMessage(pageUrl, scannedPageCount) {
  const summary = `${scannedPageCount}ページを解析しました。`;
  try {
    return `${new URL(pageUrl).host} · ${summary}`;
  } catch {
    return summary;
  }
}

function formatUrlForDisplay(url) {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname
      .split("/")
      .map((segment) => safeDecodeURIComponent(segment))
      .join("/");
    const search = parsed.search
      ? parsed.search
          .slice(1)
          .split("&")
          .map((pair) =>
            pair
              .split("=")
              .map((part) => safeDecodeURIComponent(part))
              .join("="),
          )
          .join("&")
      : "";

    return `${parsed.origin}${path}${search ? `?${search}` : ""}${parsed.hash}`;
  } catch {
    return safeDecodeURIComponent(url);
  }
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(String(value || ""));
  } catch {
    return String(value || "");
  }
}
