import assert from 'node:assert/strict';
import { it } from 'node:test';
import { localD1 } from '../scripts/local-d1.mjs';
import { sha256 } from '../src/private-storage.js';
import { onRequest as middleware } from '../functions/_middleware.js';
import { onRequest as auth } from '../functions/api/auth.js';
import { onRequest as saved } from '../functions/api/saved.js';
import { onRequestPost as importSaved } from '../functions/api/import.js';
import { onRequestGet as historyGet, onRequestPatch as historyPatch, onRequestPost as historyPost, onRequestDelete as historyDelete } from '../functions/api/history.js';
import { onRequestPost as checkLink } from '../functions/api/check-link.js';
import { onRequestPost as checkOpened } from '../functions/api/check-opened.js';
import { onRequestPost as checkPage } from '../functions/api/check-page.js';
import { onRequestPost as extract } from '../functions/api/extract.js';

const origin = 'https://extractor.example.com';
const password = 'test-only-random-password-0123456789';
async function fixture(t) {
  const DB = localD1();
  t.after(() => DB.sqlite.close());
  const env = { DB, OWNER_PASSWORD_SHA256: await sha256(password) };
  let cookie = '';
  const historyHandlers = { GET: historyGet, PATCH: historyPatch, POST: historyPost, DELETE: historyDelete };
  async function request(path, method = 'GET', body, extra = {}) {
    const req = new Request(origin + path, { method,
      headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie, ...extra },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const handler = { '/api/auth': auth, '/api/saved': saved, '/api/import': importSaved, '/api/history': historyHandlers[method], '/api/check-link': checkLink, '/api/check-page': checkPage, '/api/check-opened': checkOpened, '/api/extract': extract }[new URL(req.url).pathname];
    const context = { request: req, env, next: () => handler ? handler(context) : new Response('private page') };
    return middleware(context);
  }
  async function login() {
    const response = await request('/api/auth', 'POST', { password });
    assert.equal(response.status, 200);
    cookie = response.headers.get('Set-Cookie').split(';')[0];
    return response;
  }
  return { request, login, env, get cookie() { return cookie; } };
}

it('protects all APIs and private pages; missing configuration fails closed', async (t) => {
  const f = await fixture(t);
  for (const path of ['/api/saved', '/api/history', '/api/check-link', '/api/extract', '/api/download?url=https://media.example/a.mp4']) {
    assert.equal((await f.request(path)).status, 401);
  }
  for (const path of ['/', '/saved', '/saved.html', '/history', '/mp4.html?url=x']) {
    const response = await f.request(path);
    assert.equal(response.status, 302);
    assert.ok(response.headers.get('Location').startsWith('/login.html?next='));
  }
  f.env.OWNER_PASSWORD_SHA256 = '';
  assert.equal((await f.request('/api/saved')).status, 503);
});

it('logs in with a secure cookie, rejects cross-origin writes and revokes logout/rotated sessions', async (t) => {
  const f = await fixture(t);
  const login = await f.login();
  const cookie = login.headers.get('Set-Cookie');
  assert.match(cookie, /^__Host-vue_session=/);
  assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=2592000; Secure/);
  const row = f.env.DB.sqlite.prepare('SELECT * FROM sessions').get();
  assert.notEqual(row.token_hash, f.cookie.split('=')[1]);
  assert.equal((await f.request('/api/saved')).status, 200);
  assert.equal((await f.request('/api/saved', 'POST', { url: 'https://media.example/a.mp4' }, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await f.request('/api/auth', 'POST', { password }, { Origin: '' })).status, 403);
  assert.equal((await f.request('/api/auth', 'DELETE')).status, 200);
  assert.equal((await f.request('/api/saved')).status, 401);
  await f.login();
  f.env.OWNER_PASSWORD_SHA256 = await sha256('a new password');
  assert.equal((await f.request('/api/saved')).status, 401);
});

it('rate limits failed passwords and expires sessions', async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 5; i++) assert.equal((await f.request('/api/auth', 'POST', { password: 'wrong' })).status, 401);
  assert.equal((await f.request('/api/auth', 'POST', { password })).status, 429);
  f.env.DB.sqlite.prepare('UPDATE login_attempts SET expires_at = 0').run();
  await f.login();
  f.env.DB.sqlite.prepare('UPDATE sessions SET expires_at = 0').run();
  assert.equal((await f.request('/api/saved')).status, 401);
});

it('persists shared bookmarks, deduplicates and paginates tied timestamps without gaps', async (t) => {
  const f = await fixture(t);
  await f.login();
  const items = Array.from({ length: 75 }, (_, i) => ({ url: `https://media.example/${String(i).padStart(3, '0')}.mp4`, savedAt: '2026-01-01T00:00:00.000Z' }));
  for (let i = 0; i < items.length; i += 40) assert.equal((await f.request('/api/import', 'POST', { items: items.slice(i, i + 40) })).status, 200);
  const first = await (await f.request('/api/saved')).json();
  assert.equal(first.items.length, 50);
  const second = await (await f.request(`/api/saved?cursor=${encodeURIComponent(first.cursor)}`)).json();
  assert.equal(second.items.length, 25);
  assert.equal(second.cursor, null);
  assert.equal(new Set([...first.items, ...second.items].map((item) => item.url)).size, 75);
  const response = await f.request('/api/saved', 'POST', { ...items[0], source: 'updated', sourcePage: 'https://page.example/video', kind: 'hls' });
  assert.equal(response.status, 200);
  const updated = (await response.json()).item;
  await f.request('/api/import', 'POST', { items: [items[0]] });
  const current = (await (await f.request('/api/saved')).json()).items[0];
  assert.equal(current.source, 'updated');
  assert.equal(current.sourcePage, 'https://page.example/video');
  assert.equal(current.savedAt, updated.savedAt);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM saved_videos').get().n, 75);
  assert.equal((await f.request('/api/saved', 'DELETE', { url: items[0].url })).status, 200);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM saved_videos').get().n, 74);
});

it('saves video titles, keeps them on untitled re-saves, and deletes them with the video', async (t) => {
  const f = await fixture(t);
  await f.login();
  const url = 'https://media.example/a.mp4';
  const titles = async () => (await (await f.request('/api/saved')).json()).items.map((item) => item.title);
  await f.request('/api/import', 'POST', { items: [{ url, savedAt: '2026-01-01T00:00:00.000Z' }] });
  assert.deepEqual(await titles(), ['']);
  assert.equal((await (await f.request('/api/saved', 'POST', { url, title: ' 夏の\n記録 ' })).json()).item.title, '夏の 記録');
  await f.request('/api/saved', 'POST', { url });
  assert.deepEqual(await titles(), ['夏の 記録']);
  await f.request('/api/saved', 'PATCH', { url, starred: true });
  assert.equal((await (await f.request('/api/saved?starred=1')).json()).items[0].title, '夏の 記録');
  await f.request('/api/saved', 'DELETE', { url });
  await f.request('/api/saved', 'POST', { url });
  assert.deepEqual(await titles(), ['']);
});

it('rejects unsafe URLs and invalid imports without partially saving data', async (t) => {
  const f = await fixture(t);
  await f.login();
  for (const item of [{ url: 'javascript:alert(1)' }, { url: 'https://media.example/a', thumbnailUrl: 'data:image/png,abc' }]) {
    assert.equal((await f.request('/api/saved', 'POST', item)).status, 400);
  }
  const response = await f.request('/api/import', 'POST', { items: [{ url: 'https://media.example/good.mp4' }, { url: 'bad' }] });
  assert.equal(response.status, 400);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM saved_videos').get().n, 0);
  assert.equal((await f.request('/api/import', 'POST', { items: Array(41).fill({ url: 'https://media.example/a.mp4' }) })).status, 400);
  assert.equal((await f.request('/api/saved', 'POST', null)).status, 400);
  assert.equal((await f.request('/api/auth', 'POST', [])).status, 400);
  assert.equal((await f.request('/api/saved', 'POST', { url: `https://media.example/${'x'.repeat(70000)}` })).status, 413);
});

it('groups new and legacy extractions, retains thumbnails, and deletes only the selected page', async (t) => {
  const f = await fixture(t);
  await f.login();
  const url = 'https://page.example/watch/video';
  const legacy = 'https://page.example/legacy';
  const thumbnailUrl = 'https://media.example/posters/cover';
  for (const [page, date] of [[legacy, '2026-01-01'], [url, '2026-01-02'], [url, '2026-01-03']]) {
    await f.env.DB.prepare(`INSERT INTO extraction_history
      (input_url,page_url,result_count,scanned_page_count,created_at) VALUES (?,?,?,?,?)`)
      .bind(page, page, 2, 1, `${date}T00:00:00.000Z`).run();
  }
  t.mock.method(globalThis, 'fetch', async () => new Response(`
    <head><title>Web Player</title><meta property="og:title" content="夏 &amp; 冬 &#x2605;">
    <meta property="og:image" content="${thumbnailUrl}"></head>
    <body><video src="https://media.example/a.mp4"></video></body>`, { headers: { 'Content-Type': 'text/html' } }));
  for (let i = 0; i < 2; i++) {
    const response = await f.request('/api/extract', 'POST', { url });
    assert.equal((await response.json()).historySaved, true);
  }
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM exploration_totals').get().n, 1);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM extraction_history').get().n, 3);
  await f.request('/api/extract', 'POST', { url: 'not a URL' });
  await f.login();
  const data = await (await f.request('/api/history')).json();
  assert.equal(data.items.length, 2);
  assert.equal(data.items[0].inputUrl, url);
  assert.equal(data.items[0].title, '夏 & 冬 ★');
  assert.equal(data.items[0].count, 1);
  assert.equal(data.items[0].searchCount, 4);
  assert.equal(data.items[0].thumbnailUrl, thumbnailUrl);
  assert.equal(data.items[1].inputUrl, legacy);
  assert.equal(data.items[1].title, '');
  assert.equal(data.items[1].count, 2);
  assert.equal(data.cursor, null);
  const displayed = await (await f.request('/api/history?order=display')).json();
  assert.deepEqual(displayed.items.map((item) => item.inputUrl), [legacy, url]);
  assert.equal((await f.request('/api/history', 'PATCH', { url, starred: true })).status, 200);
  assert.equal((await f.request('/api/history', 'DELETE', { view: 'pages', url }, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await f.request('/api/history', 'DELETE', { view: 'pages', url })).status, 200);
  const remaining = await (await f.request('/api/history')).json();
  assert.deepEqual(remaining.items.map((item) => item.inputUrl), [legacy]);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM analysis_favorites').get().n, 0);
});

it('counts opens per page, keeps thumbnails, and can delete an opened URL independently of saved videos', async (t) => {
  const f = await fixture(t);
  const sourcePage = 'https://page.example/watch/video';
  const url = 'https://media.example/clip.mp4?token=abc';
  const thumbnailUrl = 'https://media.example/cover.webp';
  const item = { url, sourcePage, title: '夏の動画', kind: 'file', thumbnailUrl, displayIndex: 5 };
  assert.equal((await f.request('/api/history', 'POST', item)).status, 401);
  await f.login();
  t.mock.method(globalThis, 'fetch', async () => new Response('<title>夏の記録</title>', {
    headers: { 'Content-Type': 'text/html' },
  }));
  assert.equal((await f.request('/api/extract', 'POST', { url: sourcePage })).status, 200);
  await f.env.DB.prepare(`INSERT INTO opened_video_history (source_page, url, title, kind, opened_at)
    VALUES (?, ?, ?, ?, ?)`).bind(sourcePage, url, '旧タイトル', 'file', '2026-01-01T00:00:00.000Z').run();
  assert.equal((await f.request('/api/history', 'POST', item, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await f.request('/api/history', 'POST', { ...item, url: 'javascript:alert(1)' })).status, 400);
  const earlier = 'https://media.example/first.mp4';
  for (const click of [item, { url: earlier, sourcePage, displayIndex: 1 },
    { ...item, title: '', thumbnailUrl: '', displayIndex: undefined }, { ...item, sourcePage: 'https://page.example/other' }]) {
    assert.equal((await f.request('/api/history', 'POST', click)).status, 200);
  }
  await f.login();
  const { items, cursor } = await (await f.request('/api/history?view=opened')).json();
  assert.equal(items.length, 3);
  const opened = items.find((entry) => entry.url === url && entry.sourcePage === sourcePage);
  assert.equal(opened.url, url);
  assert.equal(opened.title, '夏の動画');
  assert.equal(opened.pageTitle, '夏の記録');
  assert.equal(opened.openCount, 3);
  assert.equal(opened.thumbnailUrl, thumbnailUrl);
  assert.equal(opened.displayIndex, 5);
  assert.equal(items.find((entry) => entry.sourcePage !== sourcePage).pageTitle, '');
  assert.equal(cursor, null);
  const displayed = await (await f.request('/api/history?view=opened&order=display')).json();
  assert.deepEqual(displayed.items.filter((entry) => entry.sourcePage === sourcePage).map((entry) => entry.url), [earlier, url]);
  assert.equal((await f.request('/api/saved', 'POST', { url })).status, 200);
  assert.equal((await f.request('/api/history', 'DELETE', { view: 'opened', url, sourcePage })).status, 200);
  const remaining = await (await f.request('/api/history?view=opened')).json();
  assert.equal(remaining.items.length, 2);
  assert.ok(remaining.items.every((entry) => entry.url !== url || entry.sourcePage !== sourcePage));
  assert.equal((await (await f.request('/api/saved')).json()).items[0].url, url);
});

it('stars opened videos per page, keeps stars across new signatures, and filters without gaps', async (t) => {
  const f = await fixture(t);
  await f.login();
  const sourcePage = 'https://page.example/d/1';
  const signed = (n) => `https://media.example/a.mp4?token=${n}`;
  const star = (url, starred, page = sourcePage) => f.request('/api/history', 'PATCH', { view: 'opened', url, sourcePage: page, starred });
  const list = async (query = '') => (await f.request(`/api/history?view=opened${query}`)).json();
  await f.request('/api/history', 'POST', { url: signed(1), sourcePage });
  await f.request('/api/history', 'POST', { url: signed(1), sourcePage: 'https://page.example/d/2' });
  await f.request('/api/saved', 'POST', { url: signed(1) });
  assert.equal((await star(signed(1), true)).status, 200);
  assert.equal((await star(signed(1), 'yes')).status, 400);
  assert.equal((await star('https://media.example/missing.mp4', true)).status, 404);
  assert.deepEqual((await list('&starred=1')).items.map((item) => item.sourcePage), [sourcePage]);
  assert.equal((await (await f.request('/api/saved')).json()).items[0].starred, false);
  await f.request('/api/history', 'POST', { url: signed(2), sourcePage });
  assert.deepEqual((await list('&starred=1')).items.map((item) => item.url), [signed(2)]);
  assert.equal((await star(signed(2), false)).status, 200);
  assert.deepEqual((await list('&starred=1')).items, []);
  await star(signed(2), true);
  await f.request('/api/history', 'DELETE', { view: 'opened', url: signed(2), sourcePage });
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM opened_video_favorites').get().n, 0);
  for (let i = 0; i < 60; i++) {
    const url = `https://media.example/${i}.mp4`;
    await f.request('/api/history', 'POST', { url, sourcePage });
    if (i % 12) await star(url, true);
  }
  for (const order of ['', '&order=display']) {
    const first = await list(`&starred=1${order}`);
    const second = first.cursor ? await list(`&starred=1${order}&cursor=${encodeURIComponent(first.cursor)}`) : { items: [] };
    const all = [...first.items, ...second.items];
    assert.equal(first.items.length, 50);
    assert.equal(all.length, 55);
    assert.equal(new Set(all.map((item) => item.url)).size, 55);
    assert.ok(all.every((item) => item.starred));
  }
});

it('merges opens whose URLs differ only by signature, but keeps distinct videos apart', async (t) => {
  const f = await fixture(t);
  await f.login();
  const sourcePage = 'https://page.example/d/1';
  const signed = (file, n) => `https://media.example/${file}?X-Amz-Date=${n}&X-Amz-Expires=600&X-Amz-Signature=s${n}`;
  const open = async (url, extra = {}) => assert.equal(
    (await f.request('/api/history', 'POST', { url, sourcePage, title: 'clip', ...extra })).status, 200);
  const list = async (query = '') => (await (await f.request(`/api/history?view=opened${query}`)).json()).items;
  await list(); // Creates the history tables.
  // A legacy row without statistics counts as one open.
  await f.env.DB.prepare(`INSERT INTO opened_video_history (source_page, url, title, kind, opened_at)
    VALUES (?, ?, ?, ?, ?)`).bind(sourcePage, signed('a.mp4', 1), 'clip', 'file', '2026-01-01T00:00:00.000Z').run();
  await open('https://other.example/z.mp4', { sourcePage: 'https://page.example/d/2' });
  await open(signed('a.mp4', 2), { thumbnailUrl: 'https://media.example/a.jpg', displayIndex: 3 });
  await open(signed('a.mp4', 3), { title: '' });
  await open(signed('a.mp4', 3));
  let items = await list('&order=display');
  assert.equal(items.length, 2);
  assert.deepEqual({ ...items[0], id: 0, openedAt: '' }, { id: 0, url: signed('a.mp4', 3), title: 'clip', kind: 'file', sourcePage,
    pageTitle: '', openedAt: '', openCount: 4, thumbnailUrl: 'https://media.example/a.jpg', displayIndex: 3, starred: false, linkCheck: null });
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM opened_video_stats').get().n, 2);

  await open(signed('b.mp4', 1));
  await open('https://media.example/watch?token=one');
  await open('https://media.example/watch?token=two');
  await open('https://media.example/play.mp4?id=1&token=a');
  await open('https://media.example/play.mp4?id=2&token=a');
  await open('https://media.example/play.mp4?token=b&id=2&expires=9');
  await open('https://media.example/list.m3u8?token=a', { title: 'one' });
  await open('https://media.example/list.m3u8?token=b', { title: 'two' });
  items = await list();
  assert.equal(items.length, 9);
  assert.equal(items.find((item) => item.url.includes('id=2')).openCount, 2);
  // A start position does not make another video.
  await open('https://media.example/start.mp4#t=0.1');
  await open('https://media.example/start.mp4');
  await open('https://media.example/start.mp4#t=0.1');
  items = await list();
  assert.equal(items.length, 10);
  assert.equal(items.find((item) => item.url.includes('/start.mp4')).openCount, 3);
  // A signed player page is the same source page.
  await open('https://media.example/s.mp4?token=1', { sourcePage: 'https://media.example/s.mp4?token=1' });
  await open('https://media.example/s.mp4?token=2', { sourcePage: 'https://media.example/s.mp4?token=2' });
  assert.equal((await list()).length, 11);
  assert.equal((await f.request('/api/history', 'DELETE', { view: 'opened', url: signed('a.mp4', 3), sourcePage })).status, 200);
  assert.ok((await list()).every((item) => !item.url.includes('/a.mp4')));
});

it('infers missing Vidly thumbnails in both history views without replacing recorded ones', async (t) => {
  const f = await fixture(t);
  await f.login();
  const folder = 'https://vid.vidly.me/0a1b2c3d-1111-2222-3333-444455556666/';
  const url = `${folder}playlist.m3u8`;
  const sourcePage = 'https://page.example/abc123/watch';
  const thumbnails = async (view) => Object.fromEntries((await (await f.request(`/api/history?view=${view}`)).json()).items
    .map((item) => [item.url || item.inputUrl, item.thumbnailUrl]));
  const others = ['https://vid.vidly.me/about/playlist.m3u8', `${folder.replace('vid.vidly.me', 'other.example')}playlist.m3u8`];
  for (const video of [url, ...others]) {
    assert.equal((await f.request('/api/history', 'POST', { url: video, sourcePage })).status, 200);
  }
  assert.deepEqual(await thumbnails('opened'), { [url]: `${folder}thumbnail.jpg`, [others[0]]: '', [others[1]]: '' });
  const recorded = 'https://media.example/recorded.jpg';
  await f.request('/api/history', 'POST', { url, sourcePage, thumbnailUrl: recorded });
  assert.equal((await thumbnails('opened'))[url], recorded);

  t.mock.method(globalThis, 'fetch', async () => new Response(`<body><video src="${url}"></video></body>`,
    { headers: { 'Content-Type': 'text/html' } }));
  assert.equal((await f.request('/api/extract', 'POST', { url: sourcePage })).status, 200);
  assert.equal((await thumbnails('pages'))[sourcePage], `${folder}thumbnail.jpg`);
});

it('checks explored pages and hides the ones that cannot be viewed, except starred pages', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/check-page', 'POST', { url: 'https://site.example/watch/ok' })).status, 401);
  await f.login();
  const page = (name) => `https://site.example/watch/${name}`;
  const names = ['ok', 'gone', 'empty', 'star', 'forbidden', 'offline', 'challenge', 'deadvideos', 'badlink', 'external', 'script', 'changed'];
  for (const [index, name] of names.entries()) {
    await f.env.DB.prepare(`INSERT INTO extraction_history (input_url,page_url,result_count,scanned_page_count,created_at)
      VALUES (?,?,?,?,?)`).bind(page(name), page(name), name === 'changed' ? 7 : 0, 1, `2026-01-${10 + index}T00:00:00.000Z`).run();
  }
  const html = (body, status = 200) => new Response(`<body>${body}</body>`, { status, headers: { 'Content-Type': 'text/html' } });
  t.mock.method(globalThis, 'fetch', async (input) => {
    const { href, hostname, pathname } = new URL(input);
    if (hostname === 'blocked.example' || pathname === '/watch/linked') return html('', 403);
    if (pathname === '/ok.mp4') return new Response('media', { headers: { 'Content-Type': 'video/mp4' } });
    if (pathname === '/dead.mp4') return new Response('', { status: 404 });
    if (href === page('gone')) return html('', 404);
    if (href === page('forbidden')) return html('', 403);
    if (href === page('offline')) throw new TypeError('offline');
    return html({
      ok: '<video src="https://media.example/ok.mp4" poster="https://media.example/ok.jpg"></video>',
      challenge: '<script src="/cdn-cgi/challenge-platform/x.js"></script>',
      deadvideos: '<video src="https://media.example/dead.mp4"></video>',
      badlink: '<a href="/watch/linked">next</a>', external: '<a href="https://blocked.example/a">ad</a>',
      script: '<script>play({ fallback: "/dead.mp4" })</script>',
    }[pathname.split('/').at(-1)] || 'no videos');
  });
  const list = async () => (await (await f.request('/api/history')).json()).items;
  const before = (await list()).map((item) => item.inputUrl);
  assert.equal((await f.request('/api/history', 'PATCH', { url: page('star'), starred: true })).status, 200);
  const checked = {};
  for (const name of names) {
    const response = await f.request('/api/check-page', 'POST', { url: page(name) });
    assert.equal(response.status, 200, name);
    const data = await response.json();
    checked[name] = `${data.check.status}${data.deleted ? ' deleted' : data.hidden ? ' hidden' : ''}`;
  }
  assert.deepEqual(checked, { ok: 'available', gone: 'dead hidden', empty: 'empty hidden', star: 'empty', forbidden: 'unknown hidden',
    offline: 'unknown hidden', challenge: 'unknown hidden', deadvideos: 'empty hidden', badlink: 'unknown hidden', external: 'empty hidden',
    script: 'unknown hidden', changed: 'unknown hidden' });
  const items = await list();
  const visible = [page('ok'), page('star')];
  assert.deepEqual(items.map((item) => item.inputUrl), before.filter((url) => visible.includes(url)));
  const hidden = await (await f.request('/api/history?hidden=1')).json();
  assert.deepEqual(hidden.items.map((item) => item.inputUrl), before.filter((url) => !visible.includes(url)));
  assert.equal(hidden.hiddenCount, names.length - 2);
  const ok = items.find((item) => item.inputUrl === page('ok'));
  assert.deepEqual([ok.count, ok.searchCount, ok.thumbnailUrl, ok.createdAt, ok.linkCheck.status],
    [1, 1, 'https://media.example/ok.jpg', '2026-01-10T00:00:00.000Z', 'available']);
  assert.equal(hidden.items.find((item) => item.inputUrl === page('forbidden')).linkCheck.httpStatus, 403);
  assert.equal((await f.request('/api/check-page', 'POST', { url: page('missing') })).status, 404);
  assert.equal((await f.request('/api/check-page', 'POST', { url: page('ok') }, { Origin: 'https://other.example' })).status, 403);
});

it('deletes a page that cannot be viewed on five separate days in a row, counting each Japanese day once', async (t) => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T01:00:00Z') });
  await f.login();
  const url = 'https://site.example/watch/lost';
  const starred = 'https://site.example/watch/star';
  for (const page of [url, starred]) await f.env.DB.prepare(`INSERT INTO extraction_history
    (input_url,page_url,result_count,scanned_page_count,created_at) VALUES (?,?,?,?,?)`).bind(page, page, 7, 1, '2026-01-01T00:00:00.000Z').run();
  let status = 530;
  t.mock.method(globalThis, 'fetch', async () => new Response(status === 200 ? '<video src="/a.mp4"></video>' : '', {
    status, headers: { 'Content-Type': 'text/html' } }));
  const check = async (time, page = url) => {
    t.mock.timers.setTime(Date.parse(time));
    const data = await (await f.request('/api/check-page', 'POST', { url: page })).json();
    return [data.check.unreachableDays, data.deleted];
  };
  // A check stored before this feature existed counts as its day.
  await f.request('/api/history');
  await f.env.DB.prepare('INSERT INTO exploration_checks VALUES (?, ?, ?, ?, ?)')
    .bind(url, 'unknown', 530, '', '2026-12-27T00:30:00.000Z').run();
  assert.deepEqual(await check('2026-12-27T01:00:00Z'), [1, false]);
  assert.deepEqual(await check('2026-12-27T14:59:00Z'), [1, false]);
  assert.deepEqual(await check('2026-12-27T15:01:00Z'), [2, false]);
  assert.deepEqual(await check('2026-12-30T01:00:00Z'), [3, false]);
  const item = (await (await f.request('/api/history?hidden=1')).json()).items.find((entry) => entry.inputUrl === url);
  assert.equal(item.linkCheck.unreachableDays, 3);
  status = 403;
  assert.deepEqual(await check('2026-12-31T01:00:00Z'), [4, false]);
  // Finding videos again, by exploring, ends the run and shows the page.
  status = 200;
  assert.equal((await f.request('/api/extract', 'POST', { url })).status, 200);
  assert.equal((await (await f.request('/api/history')).json()).items.length, 2);
  status = 530;
  for (const [index, day] of ['02', '03', '04', '05', '05', '06'].entries()) {
    status = [530, 526, 404][index % 3]; // Any reason counts.
    assert.deepEqual(await check(`2027-01-${day}T0${index}:00:00Z`), [[1, 2, 3, 4, 4, 5][index], index === 5]);
  }
  await f.request('/api/history', 'PATCH', { url: starred, starred: true });
  for (let day = 7; day <= 12; day++) assert.equal((await check(`2027-01-${String(day).padStart(2, '0')}T01:00:00Z`, starred))[1], false);
  assert.deepEqual((await (await f.request('/api/history')).json()).items.map((entry) => entry.inputUrl), [starred]);
  status = 526;
  const failed = await f.request('/api/extract', 'POST', { url });
  assert.equal(failed.status, 502);
  assert.match((await failed.json()).error, /証明書/);
});

it('hides opened videos that cannot be viewed and deletes them after five separate days, except starred ones', async (t) => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T01:00:00Z') });
  assert.equal((await f.request('/api/check-opened', 'POST', { url: 'https://media.example/a.mp4' })).status, 401);
  await f.login();
  const sourcePage = 'https://page.example/watch';
  const video = (name) => `https://media.example/${name}.mp4`;
  const embed = 'https://player.example/embed/1';
  for (const name of ['ok', 'gone', 'star', 'expired']) await f.request('/api/history', 'POST', { url: video(name), sourcePage });
  await f.request('/api/history', 'POST', { url: embed, sourcePage, kind: 'embed' });
  await f.request('/api/history', 'PATCH', { view: 'opened', url: video('star'), sourcePage, starred: true });
  await f.request('/api/saved', 'POST', { url: video('gone') });
  let recovered = false;
  t.mock.method(globalThis, 'fetch', async (input) => {
    const { href } = new URL(input);
    if (href === embed) return new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } });
    if (href === video('ok') || recovered) return new Response('media', { headers: { 'Content-Type': 'video/mp4' } });
    return new Response('', { status: href === video('expired') ? 403 : 404 });
  });
  const check = async (url, time) => {
    if (time) t.mock.timers.setTime(Date.parse(time));
    const data = await (await f.request('/api/check-opened', 'POST', { url, sourcePage })).json();
    return [data.check.status, data.check.unreachableDays, data.hidden, data.deleted];
  };
  const list = async (query = '') => {
    const data = await (await f.request(`/api/history?view=opened${query}`)).json();
    return { urls: data.items.map((item) => item.url).sort(), hidden: data.hiddenCount };
  };
  assert.deepEqual(await check(video('ok')), ['available', undefined, false, false]);
  assert.deepEqual(await check(embed), ['available', undefined, false, false]);
  assert.deepEqual(await check(video('gone')), ['dead', 1, true, false]);
  assert.deepEqual(await check(video('expired')), ['unknown', 1, true, false]);
  assert.deepEqual(await check(video('star')), ['dead', 1, false, false]);
  assert.deepEqual(await list(), { urls: [video('ok'), video('star'), embed].sort(), hidden: 2 });
  assert.deepEqual((await list('&hidden=1')).urls, [video('expired'), video('gone')]);
  // The same day in Japan counts once.
  assert.deepEqual(await check(video('gone'), '2026-12-27T14:59:00Z'), ['dead', 1, true, false]);
  assert.deepEqual(await check(video('gone'), '2026-12-27T15:01:00Z'), ['dead', 2, true, false]);
  // Viewing it again starts the count over, and so does opening it.
  recovered = true;
  assert.deepEqual(await check(video('gone')), ['available', undefined, false, false]);
  recovered = false;
  await f.request('/api/history', 'POST', { url: video('expired'), sourcePage });
  assert.equal((await list()).hidden, 0);
  for (let day = 1; day <= 5; day++) {
    const time = `2027-01-0${day}T01:00:00Z`;
    assert.deepEqual(await check(video('gone'), time), ['dead', day, day < 5, day === 5]);
    assert.equal((await check(video('star'), time))[3], false);
  }
  assert.deepEqual(await list(), { urls: [video('expired'), video('ok'), video('star'), embed].sort(), hidden: 0 });
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM opened_video_checks WHERE url = ?').get(video('gone')).n, 0);
  assert.equal((await (await f.request('/api/saved')).json()).items[0].url, video('gone'));
  assert.equal((await f.request('/api/check-opened', 'POST', { url: video('gone'), sourcePage })).status, 404);
  assert.equal((await f.request('/api/check-opened', 'POST', { url: video('ok'), sourcePage }, { Origin: 'https://other.example' })).status, 403);
});

it('does not treat provider API failures as a page without videos', async (t) => {
  const f = await fixture(t);
  await f.login();
  const url = 'https://share.example/abc123';
  const responses = [
    [() => { throw new TypeError('offline'); }, 'unknown'],
    [() => new Response('<html></html>'), 'unknown'],
    [() => Response.json({ code: 0, data: {} }, { status: 503 }), 'unknown'],
    [() => Response.json({ code: 500, data: null }), 'unknown'],
    [() => Response.json({ code: 429, data: null }), 'unknown'],
    [() => Response.json({ code: 0, data: { info: { renamed: true } } }), 'unknown'],
    [() => Response.json({ code: 1002003004, data: null }), 'empty'],
    [() => Response.json({ code: 0, data: null }), 'empty'],
    [() => new Response('', { status: 404 }), 'empty'],
  ];
  for (const [index, [respond, expected]] of responses.entries()) {
    await f.env.DB.prepare(`INSERT INTO extraction_history (input_url,page_url,result_count,scanned_page_count,created_at)
      VALUES (?,?,?,?,?)`).bind(url, url, 7, 1, '2026-01-01T00:00:00.000Z').run();
    const mock = t.mock.method(globalThis, 'fetch', async (input) => String(input) === url
      ? new Response('<div id="app"></div>', { headers: { 'Content-Type': 'text/html' } }) : respond());
    const data = await (await f.request('/api/check-page', 'POST', { url })).json();
    assert.deepEqual([data.check.status, data.deleted], [expected, false], `response ${index}`);
    mock.mock.restore();
  }
});

it('persists stars and link checks across sessions, re-saves and legacy imports', async (t) => {
  const f = await fixture(t);
  await f.login();
  const url = 'https://media.example/a.mp4?token=a%2Bb';
  await f.request('/api/saved', 'POST', { url });
  assert.equal((await f.request('/api/saved', 'PATCH', { url, starred: true })).status, 200);
  t.mock.method(globalThis, 'fetch', async () => new Response('media', { headers: { 'Content-Type': 'video/mp4' } }));
  assert.equal((await (await f.request('/api/check-link', 'POST', { url })).json()).check.status, 'available');
  await f.request('/api/saved', 'POST', { url, source: 'updated' });
  await f.request('/api/import', 'POST', { items: [{ url, savedAt: '2020-01-01T00:00:00.000Z' }] });
  await f.login();
  const item = (await (await f.request('/api/saved?starred=1')).json()).items[0];
  assert.equal(item.starred, true);
  assert.equal(item.linkCheck.status, 'available');
  assert.equal(item.source, 'updated');
  assert.equal((await f.request('/api/saved', 'PATCH', { url, starred: 'false' })).status, 400);
  assert.equal((await f.request('/api/saved', 'PATCH', { url: 'https://media.example/missing.mp4', starred: true })).status, 404);
  assert.equal((await f.request('/api/check-link', 'POST', { url: 'http://localhost/a.mp4' })).status, 400);
  assert.equal((await f.request('/api/check-link', 'POST', { url }, { Origin: 'https://other.example' })).status, 403);
  await f.request('/api/saved', 'PATCH', { url, starred: false });
  assert.deepEqual((await (await f.request('/api/saved?starred=1')).json()).items, []);
});

it('stars analysis URLs across repeated history entries and paginates favorites without gaps', async (t) => {
  const f = await fixture(t);
  await f.login();
  const url = 'https://page.example/watch';
  for (let i = 0; i < 60; i++) {
    const inputUrl = i === 0 ? url : `${url}/${i}`;
    await f.env.DB.prepare('INSERT INTO extraction_history (input_url,page_url,result_count,scanned_page_count,created_at) VALUES (?,?,?,?,?)')
      .bind(inputUrl, inputUrl, 1, 1, '2026-01-01T00:00:00.000Z').run();
    await f.request('/api/history', 'PATCH', { url: inputUrl, starred: true });
    await f.request('/api/saved', 'POST', { url: `https://media.example/${i}.mp4` });
    await f.request('/api/saved', 'PATCH', { url: `https://media.example/${i}.mp4`, starred: true });
  }
  assert.equal((await f.request('/api/history', 'PATCH', { url, starred: true })).status, 200);
  await f.login();
  for (const path of ['/api/history?starred=1', '/api/history?starred=1&order=display', '/api/saved?starred=1']) {
    const first = await (await f.request(path)).json();
    const second = await (await f.request(`${path}&cursor=${encodeURIComponent(first.cursor)}`)).json();
    assert.equal(first.items.length, 50);
    assert.equal(second.items.length, 10);
    assert.equal(second.cursor, null);
    assert.ok([...first.items, ...second.items].every((item) => item.starred));
    assert.equal(new Set([...first.items, ...second.items].map((item) => item.inputUrl || item.url)).size, 60);
  }
  assert.equal((await f.request('/api/history', 'PATCH', { url, starred: 'yes' })).status, 400);
  assert.equal((await f.request('/api/history', 'PATCH', { url, starred: false }, { Origin: 'https://other.example' })).status, 403);
  await f.request('/api/history', 'PATCH', { url, starred: false });
  assert.ok((await (await f.request('/api/history?starred=1&order=display')).json()).items.every((item) => item.inputUrl !== url));
});
