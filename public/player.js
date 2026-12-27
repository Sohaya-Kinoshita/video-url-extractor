// Plays videos over the current page, so its list and scroll position stay in place.
(function () {
  let player;

  function create() {
    const dialog = document.createElement('dialog');
    dialog.className = 'player';
    dialog.setAttribute('aria-label', '動画プレーヤー');
    const video = document.createElement('video');
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    const title = document.createElement('p');
    title.className = 'player-title';
    const message = document.createElement('p');
    message.className = 'status error';
    message.setAttribute('role', 'status');
    const external = document.createElement('a');
    external.className = 'download-link';
    external.textContent = '別タブで開く';
    external.target = '_blank';
    external.rel = 'noopener noreferrer';
    external.addEventListener('click', () => video.pause());
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'primary-button';
    close.textContent = '閉じる';
    close.addEventListener('click', () => dialog.close());
    const actions = document.createElement('div');
    actions.className = 'player-actions';
    actions.append(external, close);
    dialog.append(title, video, message, actions);
    document.body.append(dialog);

    video.addEventListener('error', () => {
      if (dialog.open && video.hasAttribute('src')) message.textContent = 'この画面では再生できませんでした。「別タブで開く」をお試しください。';
    });
    video.addEventListener('playing', () => { message.textContent = ''; });
    dialog.addEventListener('close', () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
      if (history.state?.player) history.back();
    });
    return { dialog, video, title, message, external };
  }

  function canPlay(url) {
    if (!/\.m3u8$/i.test(new URL(url).pathname)) return true;
    return !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl');
  }

  function open(item) {
    player ??= create();
    player.title.textContent = item.title || '';
    player.message.textContent = '';
    player.external.href = item.url;
    player.video.src = item.url;
    if (player.dialog.open) return;
    // The browser's back button then closes the player instead of leaving the page.
    if (!history.state?.player) history.pushState({ player: true }, '');
    player.dialog.showModal();
  }

  window.addEventListener('popstate', () => {
    if (player?.dialog.open && !history.state?.player) player.dialog.close();
  });
  if (history.state?.player) history.replaceState(null, '');
  window.videoPlayer = { canPlay, open };
})();
