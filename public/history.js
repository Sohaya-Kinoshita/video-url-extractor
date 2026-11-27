const historyResults = document.querySelector('#history-results');
const historyStatus = document.querySelector('#history-status');
const historyMore = document.querySelector('#history-more');
const starredFilter = document.querySelector('#history-starred');
let historyCursor = null;
let historyItems = [];
async function loadHistory(reset = false) {
  historyMore.disabled = true;
  starredFilter.disabled = true;
  historyStatus.textContent = '';
  historyStatus.classList.remove('error');
  try {
    const params = new URLSearchParams();
    if (!reset && historyCursor) params.set('cursor', historyCursor);
    if (starredFilter.checked) params.set('starred', '1');
    const data = await window.videoUrlStorage.api(`/api/history?${params}`);
    historyItems = reset ? data.items : [...historyItems, ...data.items];
    renderHistory();
    historyCursor = data.cursor;
    historyMore.hidden = !historyCursor;
  } catch (error) {
    historyStatus.textContent = error.message;
    historyStatus.classList.add('error');
    historyMore.hidden = false;
  } finally { historyMore.disabled = false; starredFilter.disabled = false; }
}
function renderHistory() {
    historyResults.replaceChildren();
    historyResults.className = 'results';
    for (const item of historyItems) {
      const row = document.createElement('article');
      row.className = 'result-item result-item--without-thumbnail';
      const content = document.createElement('div');
      const url = document.createElement('span');
      url.className = 'url-text';
      url.textContent = item.inputUrl;
      url.title = item.inputUrl;
      const meta = document.createElement('p');
      meta.className = 'meta';
      meta.textContent = `${new Date(item.createdAt).toLocaleString('ja-JP')} · ${item.count}件 · ${item.scannedPageCount}ページ探索`;
      content.append(url, meta);
      const link = document.createElement('a');
      link.className = 'download-link';
      link.href = `/?url=${encodeURIComponent(item.inputUrl)}`;
      link.textContent = '再探索';
      const actions = document.createElement('div');
      actions.className = 'history-actions';
      const star = window.videoActions.starButton(item, '/api/history', () => {
        for (const other of historyItems) if (other.inputUrl === item.inputUrl) other.starred = item.starred;
        if (starredFilter.checked) historyItems = historyItems.filter((other) => other.starred);
        renderHistory();
      });
      actions.append(star, link);
      row.append(content, actions);
      historyResults.append(row);
    }
    if (!historyResults.childElementCount) { historyResults.className = 'results empty'; historyResults.textContent = starredFilter.checked ? '★付きの解析リンクはありません。' : '抽出履歴はまだありません。'; }
}
historyMore.addEventListener('click', () => loadHistory());
starredFilter.addEventListener('change', () => loadHistory(true));
loadHistory(true);
