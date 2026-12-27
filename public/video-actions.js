(function () {
  const storage = window.videoUrlStorage;

  function openVideo(item, original = false, displayIndex = item.displayIndex) {
    // Embedded players are whole pages of other sites, so they still need a tab of their own.
    if (!original && item.kind === 'hls') storage.openUrl(item.url);
    else if (item.kind !== 'embed' && window.videoPlayer.canPlay(item.url)) window.videoPlayer.open(item);
    else storage.openOriginalUrl(item.url);

    return storage.api('/api/history', {
      method: 'POST',
      keepalive: true,
      body: { url: item.url, title: item.title, kind: item.kind, sourcePage: item.sourcePage,
        thumbnailUrl: item.thumbnailUrl, displayIndex },
    }).catch(() => {
      const status = document.querySelector('#saved-status, #history-status, #status');
      if (status) {
        status.textContent = '開いた動画を履歴に保存できませんでした。';
        status.classList.add('error');
      }
    });
  }

  function starButton(item, path, onChange = () => {}, target = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'star-button';
    function refresh() {
      button.textContent = item.starred ? '★' : '☆';
      button.setAttribute('aria-pressed', String(!!item.starred));
      button.setAttribute('aria-label', item.starred ? '★を外す' : '★を付ける');
      button.title = button.getAttribute('aria-label');
    }
    refresh();
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const data = await storage.api(path, { method: 'PATCH', body: { ...target, url: item.inputUrl || item.url, starred: !item.starred } });
        item.starred = data.starred;
        refresh();
        onChange(item);
      } catch (error) {
        button.title = error.message;
        const status = document.querySelector('#saved-status, #history-status, #status');
        if (status) { status.textContent = error.message; status.classList.add('error'); }
      } finally { button.disabled = false; }
    });
    return button;
  }

  function linkStatus(item, meta, onCheck = () => {}, path = '/api/check-link', target = {}) {
    const badge = document.createElement('span');
    badge.setAttribute('role', 'status');
    meta.append(badge);
    function refresh(check) {
      const labels = { available: '有効', dead: 'リンク切れ', empty: '動画なし', unknown: '判定不可' };
      badge.className = `badge link-status link-status--${check?.status || 'unchecked'}`;
      badge.textContent = check ? `${labels[check.status] || '判定不可'}${check.httpStatus ? ` (HTTP ${check.httpStatus})` : ''}${check.unreachableDays ? ` ${Math.min(check.unreachableDays, 5)}/5日` : ''} · ${new Date(check.checkedAt).toLocaleString('ja-JP')}` : '未確認';
      badge.title = check?.message || 'リンクはまだ確認していません。';
    }
    refresh(item.linkCheck);
    let checking = false;
    badge.checkLink = async () => {
      if (checking) return;
      checking = true;
      try {
        const data = await storage.api(path, { method: 'POST', body: { ...target, url: item.inputUrl || item.url } });
        item.linkCheck = data.check;
        refresh(data.check);
        onCheck(data.check, data);
      } catch (error) {
        badge.className = 'badge link-status link-status--unknown';
        badge.textContent = error.message;
      } finally { checking = false; }
    };
  }

  function bulkCheck(button, container) {
    button.addEventListener('click', async () => {
      button.disabled = true;
      const badges = [...container.querySelectorAll('.link-status')];
      let completed = 0;
      const queue = [...badges];
      try {
        await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
          while (queue.length) {
            const next = queue.shift();
            if (next.isConnected) await next.checkLink();
            completed++;
            button.textContent = `確認中… ${completed}/${badges.length}`;
          }
        }));
      } finally { button.disabled = false; button.textContent = '表示中のリンクを確認'; }
    });
  }
  window.videoActions = { openVideo, starButton, linkStatus, bulkCheck };
})();
