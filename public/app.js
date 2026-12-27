const form = document.querySelector("#extract-form");
const urlInput = document.querySelector("#page-url");
const pasteButton = document.querySelector("#paste-button");
const submitButton = document.querySelector("#submit-button");
const statusEl = document.querySelector("#status");
const resultsEl = document.querySelector("#results");
const countEl = document.querySelector("#result-count");

const restoredUrl = restoreTemporaryExtraction();
const requestedUrl = new URLSearchParams(location.search).get("url");
if (requestedUrl && requestedUrl !== restoredUrl) {
  urlInput.value = requestedUrl;
  setStatus("");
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

async function extract() {
  if (submitButton.disabled) return;

  const url = urlInput.value.trim();
  if (!/^https?:\/\//i.test(url) || !urlInput.validity.valid) {
    setStatus("http または https のURLを入力してください。", true);
    return;
  }

  setLoading(true);
  setStatus("ページを取得して解析しています...");
  renderResults([]);

  try {
    const payload = await window.videoUrlStorage.api("/api/extract", {
      method: "POST",
      body: { url },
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
  } finally {
    setLoading(false);
  }
}

function renderResults(results) {
  countEl.textContent = `${results.length}件`;
  resultsEl.innerHTML = "";

  if (!results.length) {
    resultsEl.className = "results empty";
    const empty = document.createElement("p");
    empty.textContent = "動画URLはまだ検出されていません。";
    resultsEl.appendChild(empty);
    return;
  }

  resultsEl.className = "results";

  for (const item of results) {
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
    } else {
      const urlText = document.createElement("span");
      urlText.className = "url-text";
      urlText.textContent = formatUrlForDisplay(item.url);
      urlText.title = item.url;
      content.append(urlText);
    }
    // Only videos found inside a folder of the explored page say where they were.
    if (item.folder) {
      const folderText = document.createElement("p");
      folderText.className = "meta result-folder";
      folderText.textContent = `フォルダ: ${item.folder}`;
      content.append(folderText);
    }

    const actions = document.createElement("div");
    actions.className = "action-group split-actions";
    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.className = "open-button";
    openButton.textContent = "再生";
    openButton.addEventListener("click", () => {
      window.videoActions.openVideo(item, true, results.indexOf(item));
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

    actions.append(rememberButton);
    if (item.kind === "hls") {
      const mp4Button = document.createElement("button");
      mp4Button.type = "button";
      mp4Button.textContent = "MP4";
      mp4Button.addEventListener("click", () => {
        window.videoActions.openVideo(item, false, results.indexOf(item));
      });
      actions.append(mp4Button);
    } else {
      rememberButton.classList.add("wide-button");
    }
    actions.append(openButton);
    row.append(content, actions);
    resultsEl.appendChild(row);
  }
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
  const message = buildExtractedMessage(
    temporaryExtraction.pageUrl || temporaryExtraction.inputUrl || "前回のURL",
    temporaryExtraction.scannedPageCount || 1,
  );
  setStatus(`${message} 前回の結果を表示しています。`);
  return temporaryExtraction.inputUrl;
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
