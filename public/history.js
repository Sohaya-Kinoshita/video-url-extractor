const historyResults = document.querySelector('#history-results');
const historyStatus = document.querySelector('#history-status');
const historyMore = document.querySelector('#history-more');
const historySort = document.querySelector('#history-sort');
const starredFilter = document.querySelector('#history-starred');
const hiddenFilter = document.querySelector('#history-hidden');
const historyView = new URLSearchParams(location.search).get('view') === 'opened' ? 'opened' : 'pages';
const historyNoun = historyView === 'opened' ? '動画' : 'ページ';
let historyCursor = null;
let historyItems = [];
let latestLoad = 0;
let hiddenCount = 0;
let movedItems = { deleted: 0, hidden: 0, shown: 0 };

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
    if (starredFilter.checked) params.set('starred', '1');
    else if (hiddenFilter.checked) params.set('hidden', '1');
    const data = await window.videoUrlStorage.api(`/api/history?${params}`);
    if (requestId !== latestLoad) return;
    historyItems = reset ? data.items : [...historyItems, ...data.items];
    showHiddenCount(data.hiddenCount);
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
  document.querySelector('#history-hidden-label').textContent = `非表示の${historyNoun}（${count}件）`;
  document.querySelector('#history-hidden-tools').hidden = !count && !hiddenFilter.checked;
}

function renderHistory() {
  historyResults.replaceChildren();
  historyResults.className = 'results';
  if (!historyItems.length) {
    historyResults.className = 'results empty';
    const message = starredFilter.checked ? (historyView === 'opened' ? '★付きの動画はありません。' : '★付きの解析リンクはありません。')
      : hiddenFilter.checked ? `非表示の${historyNoun}はありません。`
        : hiddenCount ? `表示できる${historyNoun}はありません。「非表示の${historyNoun}」で確認できます。`
          : historyView === 'opened' ? '開いた動画はまだありません。' : '抽出履歴はまだありません。';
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
  // Untitled pages of one site can only be told apart by their path.
  const { pathname } = new URL(item.pageUrl || item.inputUrl);
  if (!item.title && pathname !== '/') content.append(textElement('span', 'url-text history-url', decodedPath(pathname)));
  const time = new Date(item.createdAt).toLocaleString('ja-JP');
  const meta = metaLines(`探索 ${item.searchCount}回 · 動画${item.count}件`, `最終 ${time}`);
  content.append(meta);

  const link = textElement('a', 'download-link open-button', '再探索');
  link.href = `/?url=${encodeURIComponent(item.inputUrl)}`;
  const star = window.videoActions.starButton(item, '/api/history', () => {
    for (const other of historyItems) if (other.inputUrl === item.inputUrl) other.starred = item.starred;
    applyStar(item);
  });
  window.videoActions.linkStatus(item, meta, (result, data) => applyCheck(item, row, data), '/api/check-page');
  const actions = document.createElement('div');
  actions.className = 'action-group history-actions';
  actions.append(link, star, createDeleteButton('pages', item));
  row.append(content, actions);
  return row;
}

function applyStar(item) {
  // Starred items are never hidden, so a star can move one between the lists.
  if (hiddenFilter.checked || (item.linkCheck && item.linkCheck.status !== 'available')) {
    loadHistory(true);
    return;
  }
  if (starredFilter.checked) historyItems = historyItems.filter((other) => other.starred);
  renderHistory();
}

function applyCheck(item, row, data) {
  const move = data.deleted ? 'deleted' : starredFilter.checked || data.hidden === hiddenFilter.checked ? ''
    : data.hidden ? 'hidden' : 'shown';
  if (move) {
    movedItems[move] += 1;
    if (move === 'hidden') showHiddenCount(hiddenCount + 1);
    else if (hiddenFilter.checked) showHiddenCount(Math.max(0, hiddenCount - 1));
    historyStatus.classList.remove('error');
    historyStatus.textContent = [
      movedItems.hidden && `見られない${historyNoun}を${movedItems.hidden}件非表示にしました。`,
      movedItems.shown && `見られるようになった${historyNoun}を${movedItems.shown}件一覧に戻しました。`,
      movedItems.deleted && `5日続けて見られなかった${historyNoun}を${movedItems.deleted}件削除しました。`,
    ].filter(Boolean).join('');
    historyItems = historyItems.filter((other) => other !== item);
    if (row.isConnected && historyItems.length) removeRow(row);
    else if (!historyItems.length && historyCursor) loadHistory(true);
    else renderHistory();
    return;
  }
  if (data.count === undefined) return;
  Object.assign(item, { count: data.count, title: data.title || item.title, thumbnailUrl: data.thumbnailUrl || item.thumbnailUrl });
  // Bulk checking still holds the other rows, so replace only this row.
  if (row.isConnected) row.replaceWith(createPageRow(item));
}

function removeRow(row) {
  const card = row.closest('.result-item');
  row.remove();
  // An opened video shares its card with the others from the same page.
  if (!card.querySelector('.history-actions')) card.remove();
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
    header.append(describePage(videos[0].pageTitle, pageUrl));
    const list = document.createElement('ul');
    list.className = 'opened-video-list';
    for (const video of videos) list.append(createOpenedVideoRow(video));
    group.append(header, list);
    historyResults.append(group);
  }
}

function createOpenedVideoRow(video) {
  const listItem = document.createElement('li');
  const url = new URL(video.url);
  const fileName = decodedPath(url.pathname).split('/').filter(Boolean).at(-1);
  const description = document.createElement('div');
  const label = textElement('strong', 'opened-video-title', video.title || fileName || url.hostname);
  label.title = video.url;
  const meta = metaLines(`開いた回数 ${video.openCount}回`, `最終 ${new Date(video.openedAt).toLocaleString('ja-JP')}`);
  description.append(label, meta);
  const open = textElement('button', 'open-button', '開く');
  open.type = 'button';
  open.addEventListener('click', async () => {
    const result = await window.videoActions.openVideo(video, true);
    if (result?.ok) await loadHistory(true);
  });
  const star = window.videoActions.starButton(video, '/api/history', () => applyStar(video),
    { view: 'opened', sourcePage: video.sourcePage });
  window.videoActions.linkStatus(video, meta, (result, data) => applyCheck(video, listItem, data), '/api/check-opened',
    { sourcePage: video.sourcePage });
  const actions = document.createElement('div');
  actions.className = 'action-group history-actions';
  actions.append(open, star, createDeleteButton('opened', video));
  const thumbnail = createHistoryThumbnail(video.thumbnailUrl, () => listItem.classList.add('opened-video--without-thumbnail'));
  if (thumbnail) listItem.append(thumbnail);
  else listItem.classList.add('opened-video--without-thumbnail');
  listItem.append(description, actions);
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
  thumbnail.className = 'thumbnail thumbnail--portrait';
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
  const heading = textElement('h2', 'result-title', title || new URL(value).hostname);
  heading.title = value;
  description.append(heading);
  return description;
}

function metaLines(...lines) {
  const meta = textElement('div', 'meta meta--lines', '');
  meta.append(...lines.map((line) => textElement('span', '', line)));
  return meta;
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
}
const checkPages = document.querySelector('#check-pages');
checkPages.addEventListener('click', () => { movedItems = { deleted: 0, hidden: 0, shown: 0 }; });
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
