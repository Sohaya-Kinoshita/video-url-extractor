const savedResultsEl = document.querySelector("#saved-results");
const savedCountEl = document.querySelector("#saved-count");

const savedStatus = document.querySelector("#saved-status");
const savedMore = document.querySelector("#saved-more");
const importButton = document.querySelector("#import-local");
const starredFilter = document.querySelector('#saved-starred');
window.videoActions.bulkCheck(document.querySelector('#check-saved'), savedResultsEl);
starredFilter.addEventListener('change', () => loadSavedVideos(true));
let savedItems = [];
let savedCursor = null;

async function loadSavedVideos(reset = false) {
  savedMore.disabled = true;
  starredFilter.disabled = true;
  savedStatus.textContent = "読み込んでいます…";
  savedStatus.classList.remove("error");
  try {
    const data = await window.videoUrlStorage.readSavedVideos(reset ? null : savedCursor, starredFilter.checked);
    savedItems = reset ? data.items : [...savedItems, ...data.items];
    savedCursor = data.cursor;
    renderSavedVideos(savedItems);
    savedMore.hidden = !savedCursor;
    savedStatus.textContent = "";
  } catch (error) {
    savedStatus.textContent = error.message;
    savedStatus.classList.add("error");
    savedMore.hidden = false;
  } finally { savedMore.disabled = false; starredFilter.disabled = false; }
}
savedMore.addEventListener("click", () => loadSavedVideos());
try { importButton.hidden = !window.videoUrlStorage.localImportNeeded(); } catch { importButton.hidden = true; }
importButton.addEventListener("click", async () => {
  importButton.disabled = true;
  try {
    const count = await window.videoUrlStorage.importLocalVideos((done, total) => {
      savedStatus.textContent = `端末の保存データを取り込み中… ${done}/${total}件`;
    });
    importButton.hidden = true;
    await loadSavedVideos(true);
    savedStatus.textContent = `${count}件の取り込みが完了しました。端末の元データも残しています。`;
  } catch (error) { savedStatus.textContent = error.message; savedStatus.classList.add("error"); }
  finally { importButton.disabled = false; }
});
loadSavedVideos(true);

function renderSavedVideos(items) {
  savedCountEl.textContent = `${items.length}件${savedCursor ? "以上" : ""}`;
  savedResultsEl.innerHTML = "";

  if (!items.length) {
    savedResultsEl.className = "results empty";
    const empty = document.createElement("p");
    empty.textContent = starredFilter.checked ? '★付きの保存動画はありません。' : "保存済みURLはありません。";
    savedResultsEl.appendChild(empty);
    return;
  }

  savedResultsEl.className = "results";

  for (const item of items) {
    const row = document.createElement("article");
    row.className = "result-item";

    if (item.thumbnailUrl) {
      row.appendChild(createThumbnail(item.thumbnailUrl));
    } else {
      row.classList.add("result-item--without-thumbnail");
    }

    const content = document.createElement("div");
    if (item.title) {
      const titleText = document.createElement("h3");
      titleText.className = "result-title";
      titleText.textContent = item.title;
      content.append(titleText);
    } else {
      const urlText = document.createElement("span");
      urlText.className = "url-text";
      urlText.textContent = formatUrlForDisplay(item.url);
      urlText.title = item.url;
      content.append(urlText);
    }

    const meta = document.createElement("div");
    meta.className = "meta";
    if (item.savedAt) meta.append(createBadge(`保存: ${formatSavedAt(item.savedAt)}`));

    content.append(meta);

    const actions = document.createElement("div");
    actions.className = "action-group";
    const starButton = window.videoActions.starButton(item, '/api/saved', () => {
      if (starredFilter.checked && !item.starred) {
        savedItems = savedItems.filter((saved) => saved.url !== item.url);
        renderSavedVideos(savedItems);
      }
    });
    // Links are checked together from the button above the list, so rows only show the outcome.
    window.videoActions.linkControls(item, meta);

    const playButton = createButton("再生", "open-button wide-button", () => {
      window.videoActions.openVideo(item, true);
    });
    const deleteButton = createButton("削除", "delete-button", async (button) => {
      if (!window.confirm(`${item.title ? `「${item.title}」` : "この動画"}を保存リストから削除しますか？`)) return;
      button.disabled = true;
      try {
        await window.videoUrlStorage.deleteSavedVideo(item.url);
        await loadSavedVideos(true);
      } catch (error) { savedStatus.textContent = error.message; savedStatus.classList.add("error"); }
      finally { button.disabled = false; }
    });

    actions.append(playButton, starButton);
    if (item.kind === "hls") {
      actions.append(createButton("MP4", "mp4-button", () => {
        window.videoActions.openVideo(item);
      }));
    }
    actions.append(deleteButton);
    row.append(content, actions);
    savedResultsEl.appendChild(row);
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

function createBadge(text) {
  const badge = document.createElement("span");
  badge.className = "badge";
  badge.textContent = text;
  return badge;
}

function createButton(text, className, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  button.addEventListener("click", () => onClick(button));
  return button;
}

function formatSavedAt(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  return new Intl.DateTimeFormat("ja-JP", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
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
