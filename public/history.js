const historyResults = document.querySelector('#history-results');
const historyStatus = document.querySelector('#history-status');
const historyMore = document.querySelector('#history-more');
const starredFilter = document.querySelector('#history-starred');
const starredTools = document.querySelector('#history-starred-tools');
const viewButtons = [...document.querySelectorAll('[data-history-view]')];
let historyView = 'pages';
let historyCursor = null;
let historyItems = [];

async function loadHistory(reset = false) {
  historyMore.disabled = true;
  starredFilter.disabled = true;
  for (const button of viewButtons) button.disabled = true;
  historyStatus.textContent = '';
  historyStatus.classList.remove('error');
  try {
    const params = new URLSearchParams();
    if (!reset && historyCursor) params.set('cursor', historyCursor);
    if (historyView === 'opened') params.set('view', 'opened');
    else if (starredFilter.checked) params.set('starred', '1');
    const data = await window.videoUrlStorage.api(`/api/history?${params}`);
    historyItems = reset ? data.items : [...historyItems, ...data.items];
    renderHistory();
    historyCursor = data.cursor;
    historyMore.hidden = !historyCursor;
  } catch (error) {
    historyStatus.textContent = error.message;
    historyStatus.classList.add('error');
    historyMore.hidden = false;
  } finally {
    historyMore.disabled = false;
    starredFilter.disabled = false;
    for (const button of viewButtons) button.disabled = false;
  }
}

function renderHistory() {
  historyResults.replaceChildren();
  historyResults.className = 'results';
  if (!historyItems.length) {
    historyResults.className = 'results empty';
    const message = historyView === 'opened' ? '開いた動画はまだありません。'
      : starredFilter.checked ? '★付きの解析リンクはありません。' : '抽出履歴はまだありません。';
    historyResults.append(textElement('p', '', message));
    return;
  }
  if (historyView === 'opened') renderOpenedVideos();
  else for (const item of historyItems) historyResults.append(createPageRow(item));
}

function createPageRow(item) {
  const row = document.createElement('article');
  row.className = 'result-item result-item--without-thumbnail';
  const content = describePage(item.title, item.pageUrl || item.inputUrl);
  const time = new Date(item.createdAt).toLocaleString('ja-JP');
  content.append(textElement('p', 'meta', `${time} · 動画${item.count}件 · ${item.scannedPageCount}ページ探索`));

  const link = textElement('a', 'download-link', '再探索');
  link.href = `/?url=${encodeURIComponent(item.inputUrl)}`;
  const star = window.videoActions.starButton(item, '/api/history', () => {
    if (historyView !== 'pages') return;
    for (const other of historyItems) if (other.inputUrl === item.inputUrl) other.starred = item.starred;
    if (starredFilter.checked) historyItems = historyItems.filter((other) => other.starred);
    renderHistory();
  });
  const actions = document.createElement('div');
  actions.className = 'history-actions';
  actions.append(star, link);
  row.append(content, actions);
  return row;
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
    const urls = videos.map((video) => video.url);
    const copy = textElement('button', '', `URLをコピー（${urls.length}件）`);
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(urls.join('\n'));
        copy.textContent = `${urls.length}件コピー済み`;
      } catch {
        historyStatus.textContent = '動画URLをコピーできませんでした。';
        historyStatus.classList.add('error');
      }
    });
    header.append(describePage(videos[0].pageTitle, pageUrl), copy);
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
  description.append(label, textElement('p', 'meta', `${url.hostname} · ${new Date(video.openedAt).toLocaleString('ja-JP')}`));
  const open = textElement('button', '', '開く');
  open.type = 'button';
  open.addEventListener('click', () => window.videoActions.openVideo(video, true));
  listItem.append(description, open);
  return listItem;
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

for (const button of viewButtons) {
  button.addEventListener('click', () => {
    if (historyView === button.dataset.historyView) return;
    historyView = button.dataset.historyView;
    for (const viewButton of viewButtons) {
      viewButton.setAttribute('aria-pressed', String(viewButton === button));
    }
    starredTools.hidden = historyView === 'opened';
    historyItems = [];
    historyCursor = null;
    historyMore.hidden = true;
    historyResults.className = 'results empty';
    historyResults.replaceChildren(textElement('p', '', '履歴を読み込んでいます…'));
    loadHistory(true);
  });
}

historyMore.addEventListener('click', () => loadHistory());
starredFilter.addEventListener('change', () => loadHistory(true));
loadHistory(true);
