const historyResults = document.querySelector('#history-results');
const historyStatus = document.querySelector('#history-status');
const historyMore = document.querySelector('#history-more');
const historySort = document.querySelector('#history-sort');
const starredFilter = document.querySelector('#history-starred');
const hiddenFilter = document.querySelector('#history-hidden');
const historyView = new URLSearchParams(location.search).get('view') === 'opened' ? 'opened' : 'pages';
let historyCursor = null;
let historyItems = [];
let latestLoad = 0;
let hiddenCount = 0;
let movedPages = { deleted: 0, hidden: 0, shown: 0 };

async function loadHistory(reset = false) {
  const requestId = ++latestLoad;
  historyMore.disabled = true;
  historySort.disabled = true;
  starredFilter.disabled = true;
  hiddenFilter.disabled = true;
  historyStatus.textContent = '';
  historyStatus.classList.remove('error');
  try {
    const params = new URLSearchParams();
    if (!reset && historyCursor) params.set('cursor', historyCursor);
    if (historySort.value === 'display') params.set('order', 'display');
    if (historyView === 'opened') params.set('view', 'opened');
    else if (starredFilter.checked) params.set('starred', '1');
    else if (hiddenFilter.checked) params.set('hidden', '1');
    const data = await window.videoUrlStorage.api(`/api/history?${params}`);
    if (requestId !== latestLoad) return;
    historyItems = reset ? data.items : [...historyItems, ...data.items];
    if (historyView === 'pages') showHiddenCount(data.hiddenCount);
    renderHistory();
    historyCursor = data.cursor;
    historyMore.hidden = !historyCursor;
  } catch (error) {
    if (requestId !== latestLoad) return;
    historyStatus.textContent = error.message;
    historyStatus.classList.add('error');
    historyMore.hidden = false;
  } finally {
    if (requestId === latestLoad) {
      historyMore.disabled = false;
      historySort.disabled = false;
      starredFilter.disabled = false;
      hiddenFilter.disabled = false;
    }
  }
}

function showHiddenCount(count) {
  hiddenCount = count;
  document.querySelector('#history-hidden-label').textContent = `非表示のページ（${count}件）`;
  document.querySelector('#history-hidden-tools').hidden = !count && !hiddenFilter.checked;
}

function renderHistory() {
  historyResults.replaceChildren();
  historyResults.className = 'results';
  if (!historyItems.length) {
    historyResults.className = 'results empty';
    const message = historyView === 'opened' ? '開いた動画はまだありません。'
      : starredFilter.checked ? '★付きの解析リンクはありません。'
        : hiddenFilter.checked ? '非表示のページはありません。'
        : hiddenCount ? '表示できるページはありません。「非表示のページ」で確認できます。' : '抽出履歴はまだありません。';
    historyResults.append(textElement('p', '', message));
    return;
  }
  if (historyView === 'opened') renderOpenedVideos();
  else for (const item of historyItems) historyResults.append(createPageRow(item));
}

function createPageRow(item) {
  const row = document.createElement('article');
  row.className = 'result-item history-page-row';
  const thumbnail = createHistoryThumbnail(item.thumbnailUrl, () => row.classList.add('result-item--without-thumbnail'));
  if (thumbnail) row.append(thumbnail);
  else row.classList.add('result-item--without-thumbnail');
  const content = describePage(item.title, item.pageUrl || item.inputUrl);
  const time = new Date(item.createdAt).toLocaleString('ja-JP');
  content.append(textElement('p', 'meta', `探索 ${item.searchCount}回 · 最終 ${time} · 動画${item.count}件`));

  const link = textElement('a', 'download-link', '再探索');
  link.href = `/?url=${encodeURIComponent(item.inputUrl)}`;
  const star = window.videoActions.starButton(item, '/api/history', () => {
    for (const other of historyItems) if (other.inputUrl === item.inputUrl) other.starred = item.starred;
    // Starred pages are never hidden, so a star can move a page between the lists.
    if (hiddenFilter.checked || (item.linkCheck && item.linkCheck.status !== 'available')) {
      loadHistory(true);
      return;
    }
    if (starredFilter.checked) historyItems = historyItems.filter((other) => other.starred);
    renderHistory();
  });
  const check = window.videoActions.linkControls(item, content.querySelector('.meta'), (result, data) => applyPageCheck(item, row, data), '/api/check-page');
  const actions = document.createElement('div');
  actions.className = 'history-actions';
  actions.append(star, link, check, createDeleteButton('pages', item));
  const body = document.createElement('div');
  body.className = 'history-body';
  body.append(content, actions);
  row.append(body);
  return row;
}

function applyPageCheck(item, row, data) {
  const move = data.deleted ? 'deleted' : starredFilter.checked || data.hidden === hiddenFilter.checked ? ''
    : data.hidden ? 'hidden' : 'shown';
  if (move) {
    movedPages[move] += 1;
    if (move === 'hidden') showHiddenCount(hiddenCount + 1);
    else if (hiddenFilter.checked) showHiddenCount(Math.max(0, hiddenCount - 1));
    historyStatus.classList.remove('error');
    historyStatus.textContent = [
      movedPages.hidden && `見られないページを${movedPages.hidden}件非表示にしました。`,
      movedPages.shown && `見られるようになったページを${movedPages.shown}件一覧に戻しました。`,
      movedPages.deleted && `5日続けて見られなかったページを${movedPages.deleted}件削除しました。`,
    ].filter(Boolean).join('');
    historyItems = historyItems.filter((other) => other.inputUrl !== item.inputUrl);
    if (row.isConnected && historyItems.length) row.remove();
    else if (!historyItems.length && historyCursor) loadHistory(true);
    else renderHistory();
    return;
  }
  if (data.count === undefined) return;
  Object.assign(item, { count: data.count, title: data.title || item.title, thumbnailUrl: data.thumbnailUrl || item.thumbnailUrl });
  // Bulk checking still holds the other rows' buttons, so replace only this row.
  if (row.isConnected) row.replaceWith(createPageRow(item));
}

function renderOpenedVideos() {
  const groups = new Map();
  for (const item of historyItems) {
    const pageUrl = item.sourcePage || new URL(item.url).origin;
    if (!groups.has(pageUrl)) groups.set(pageUrl, []);
    groups.get(pageUrl).push(item);
  }
  for (const [pageUrl, videos] of groups) {
    const group = document.createElement('article');
    group.className = 'result-item result-item--without-thumbnail';
    const header = document.createElement('header');
    header.className = 'opened-video-header';
    header.append(describePage(videos[0].pageTitle, pageUrl));
    // Without a recorded source page, the group only has the media host, which cannot be explored.
    if (videos[0].sourcePage) header.append(createCopyPageButton(videos[0].sourcePage));
    const list = document.createElement('ul');
    list.className = 'opened-video-list';
    for (const video of videos) list.append(createOpenedVideoRow(video));
    group.append(header, list);
    historyResults.append(group);
  }
}

function createCopyPageButton(pageUrl) {
  const copy = textElement('button', '', 'ページURLをコピー');
  copy.type = 'button';
  copy.title = pageUrl;
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pageUrl);
      copy.textContent = 'コピー済み';
      setTimeout(() => { copy.textContent = 'ページURLをコピー'; }, 1200);
    } catch {
      historyStatus.textContent = 'ページURLをコピーできませんでした。';
      historyStatus.classList.add('error');
    }
  });
  return copy;
}

function createOpenedVideoRow(video) {
  const listItem = document.createElement('li');
  const url = new URL(video.url);
  const fileName = decodedPath(url.pathname).split('/').filter(Boolean).at(-1);
  const description = document.createElement('div');
  const label = textElement('strong', 'opened-video-title', video.title || fileName || url.hostname);
  label.title = video.url;
  const address = textElement('span', 'url-text history-url', `${url.hostname}${decodedPath(url.pathname)}`);
  address.title = video.url;
  description.append(label, address, textElement('p', 'meta', `開いた回数 ${video.openCount}回 · 最終 ${new Date(video.openedAt).toLocaleString('ja-JP')}`));
  const open = textElement('button', '', '開く');
  open.type = 'button';
  open.addEventListener('click', async () => {
    const result = await window.videoActions.openVideo(video, true);
    if (result?.ok) await loadHistory(true);
  });
  const actions = document.createElement('div');
  actions.className = 'history-actions';
  actions.append(open, createDeleteButton('opened', video));
  const thumbnail = createHistoryThumbnail(video.thumbnailUrl, () => listItem.classList.add('opened-video--without-thumbnail'));
  if (thumbnail) listItem.append(thumbnail);
  else listItem.classList.add('opened-video--without-thumbnail');
  const body = document.createElement('div');
  body.className = 'history-body';
  body.append(description, actions);
  listItem.append(body);
  return listItem;
}

function createDeleteButton(view, item) {
  const button = textElement('button', 'delete-button', '削除');
  button.type = 'button';
  const page = view === 'pages';
  button.addEventListener('click', async () => {
    if (!window.confirm(page ? 'このページの探索履歴を削除しますか？' : 'この動画を開いた履歴を削除しますか？')) return;
    button.disabled = true;
    try {
      const body = page ? { view, url: item.inputUrl } : { view, url: item.url, sourcePage: item.sourcePage };
      await window.videoUrlStorage.api('/api/history', { method: 'DELETE', body });
      await loadHistory(true);
    } catch (error) {
      historyStatus.textContent = error.message;
      historyStatus.classList.add('error');
    } finally { button.disabled = false; }
  });
  return button;
}

function createHistoryThumbnail(url, onError) {
  if (!/^https?:\/\//i.test(url || '')) return null;
  const thumbnail = document.createElement('img');
  // Most previews are portrait, so reserve that shape until the real one is known.
  thumbnail.className = 'thumbnail thumbnail--portrait history-thumbnail';
  thumbnail.alt = '';
  thumbnail.loading = 'lazy';
  thumbnail.referrerPolicy = 'no-referrer';
  thumbnail.addEventListener('load', () => {
    thumbnail.classList.toggle('thumbnail--portrait', thumbnail.naturalHeight > thumbnail.naturalWidth);
  }, { once: true });
  thumbnail.addEventListener('error', () => {
    thumbnail.remove();
    onError?.();
  }, { once: true });
  thumbnail.src = url;
  return thumbnail;
}

function describePage(title, value) {
  const description = document.createElement('div');
  const url = new URL(value);
  const path = url.pathname === '/' ? '' : decodedPath(url.pathname);
  const heading = textElement('h2', 'result-title', title || url.hostname);
  heading.title = value;
  description.append(heading);
  if (title || path) {
    const address = textElement('span', 'url-text history-url', title ? `${url.hostname}${path}` : path);
    address.title = value;
    description.append(address);
  }
  return description;
}

function decodedPath(path) {
  try { return decodeURI(path); } catch { return path; }
}

function textElement(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

document.querySelector(`[data-history-tab="${historyView}"]`).setAttribute('aria-current', 'page');
if (historyView === 'opened') {
  document.querySelector('#history-title').textContent = '開いた動画';
  document.title = document.title.replace('探索したページ', '開いた動画');
  document.querySelector('#history-filters').hidden = true;
  document.querySelector('#history-check-tools').hidden = true;
}
const checkPages = document.querySelector('#check-pages');
checkPages.addEventListener('click', () => { movedPages = { deleted: 0, hidden: 0, shown: 0 }; });
window.videoActions.bulkCheck(checkPages, historyResults);
historyMore.addEventListener('click', () => loadHistory());
historySort.addEventListener('change', () => loadHistory(true));
for (const [filter, other] of [[starredFilter, hiddenFilter], [hiddenFilter, starredFilter]]) {
  filter.addEventListener('change', () => {
    if (filter.checked) other.checked = false;
    loadHistory(true);
  });
}
loadHistory(true);
