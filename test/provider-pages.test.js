import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createExtractionFetch, extractKnownProviderUrls, extractPageVideos, fetchHtml } from '../src/extractor.js';
import { onRequestPost } from '../functions/api/extract.js';

function row(name, id = 'folder', thumbnail = '/thumb.jpg') {
  const token = Buffer.from(JSON.stringify({ f: id, n: name, e: 2000000000 })).toString('base64url') + '.signature';
  return `<div class="fm-row" onclick="window.location.href='/go/${token}'"><img src="${thumbnail}"></div>`;
}

it('uses same-origin APIs for alphabetic and numeric /d/ IDs on compatible mirrors', async () => {
  for (const id of ['uypLsJ', '0604']) {
    const requests = [];
    const signed = 'https://media.example/video.mov?X-Amz-Signature=a%2Bb&X-Amz-Expires=600';
    const results = await extractKnownProviderUrls(`https://mirror.example/d/${id}`, async (url) => {
      requests.push(url.href);
      assert.equal(url.origin, 'https://mirror.example');
      assert.equal(url.pathname, '/api.php');
      if (url.searchParams.get('endpoint').endsWith('getInfo')) return Response.json({ code: 0, data: { info: {
        netDiskInfo: { fileName: 'fake.mp4', fileUrl: signed, coverImage: '/thumb.php?code=a' },
        extraInfo: { externalLinks: id },
      } } });
      return Response.json({ code: 0, data: { list: [{ landingPage: '/d/NextAb', m3u8Url: 'https://media.example/next.m3u8' }], total: 1 } });
    });
    assert.equal(results[0].url, signed);
    assert.equal(results[0].thumbnailUrl, 'https://mirror.example/thumb.php?code=a');
    assert.equal(results[1].sourcePage, 'https://mirror.example/d/NextAb');
    assert.equal(requests.length, 2);
    assert.ok(results.every((item) => !item.url.includes('fake.mp4')));
  }
});

it('falls back to the shared API when a /d/ mirror has no local API', async () => {
  const requests = [];
  const results = await extractKnownProviderUrls('https://mirror.example/d/AbCd', async (url) => {
    requests.push(url.href);
    if (url.pathname === '/api.php') return new Response('<html>not an API</html>');
    return Response.json({ code: 0, data: { info: { fileUrl: 'https://media.example/real.mp4' } } });
  });
  assert.equal(requests.length, 2);
  assert.equal(results[0].url, 'https://media.example/real.mp4');
});

it('uses Workers-compatible manual redirects and never follows an API redirect to a private target', async () => {
  let calls = 0;
  const results = await extractKnownProviderUrls('https://twimg.com.pl/d/AbCd12', async (_url, options) => {
    calls += 1;
    assert.equal(options.redirect, 'manual');
    return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/private-api' } });
  });
  assert.equal(calls, 1);
  assert.deepEqual(results, []);
});

it('resolves signed file rows through public HTML players, keeping thumbnails and skipping folder rows', async () => {
  const html = row('video1.mp4') + row('subfolder') + row('video2.mov');
  const calls = [];
  const results = await extractPageVideos(html, 'https://directory.example/d/0604', async (url) => {
    const parsed = new URL(url);
    calls.push(parsed.href);
    assert.equal(parsed.origin, 'https://directory.example');
    if (parsed.pathname.startsWith('/go/')) return new Response(null, { status: 302, headers: { Location: `/lp/cdn.example/${calls.length}.mov` } });
    return new Response(`<a href="${parsed.href}">Player link</a><video><source src="https://cdn.example/${parsed.pathname.split('/').at(-1)}?key=a%2Bb"></video>`, { headers: { 'Content-Type': 'text/html' } });
  });
  assert.equal(calls.length, 4);
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((item) => item.title), ['video1.mp4', 'video2.mov']);
  assert.ok(results.every((item) => new URL(item.url).hostname === 'cdn.example'));
  assert.ok(results.every((item) => item.thumbnailUrl === 'https://directory.example/thumb.jpg'));
  assert.ok(results.every((item) => item.sourcePage.startsWith('https://directory.example/lp/')));
});

it('reads a directory whose rows are loaded from its own list API', async () => {
  const html = `<div id="file-list"></div><script>fetch('/api/d/' + encodeURIComponent("1234"))</script>`;
  const results = await extractPageVideos(html, 'https://directory.example/d/1234', async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/d/1234') return Response.json({ files: [
      { file_name: '夏の動画.mp4', target_url: '/lp/1', thumb_url: '/t/1.jpg' }, { file_name: 'x', target_url: 'http://127.0.0.1/a' }, {}] });
    assert.equal(pathname, '/lp/1');
    return new Response('<video src="https://cdn.example/1.mov"></video>', { headers: { 'Content-Type': 'text/html' } });
  });
  assert.deepEqual(results.map(({ url, title, thumbnailUrl }) => [url, title, thumbnailUrl]),
    [['https://cdn.example/1.mov', '夏の動画.mp4', 'https://directory.example/t/1.jpg']]);
});

it('accepts a real media redirect without reading video bytes', async () => {
  let canceled = false;
  const results = await extractPageVideos(row('movie.mp4'), 'https://directory.example/d/1234', async (url) => {
    if (new URL(url).pathname.startsWith('/go/')) return new Response(null, { status: 302, headers: { Location: 'https://cdn.example/real.mp4?token=a%2Bb' } });
    return new Response(new ReadableStream({ cancel() { canceled = true; } }), { headers: { 'Content-Type': 'video/mp4' } });
  });
  assert.equal(canceled, true);
  assert.equal(results[0].url, 'https://cdn.example/real.mp4?token=a%2Bb');
  assert.equal(results[0].title, 'movie.mp4');
});

it('rejects private redirect targets before contacting them', async () => {
  const calls = [];
  const results = await extractPageVideos(row('movie.mp4'), 'https://directory.example/d/1234', async (url) => {
    calls.push(String(url));
    return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/private.mp4' } });
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(results, []);
});

it('resolves iframe players and retains unresolved embeds', async () => {
  const html = '<iframe src="https://player.example/embed/clip"></iframe><iframe src="https://other.example/embed/clip"></iframe>';
  const results = await extractPageVideos(html, 'https://page.example/article/clip', async (url) => {
    if (new URL(url).hostname === 'other.example') throw new Error('offline');
    return new Response('<video src="https://media.example/clip.m3u8"></video>', { headers: { 'Content-Type': 'text/html' } });
  });
  assert.ok(results.some((item) => item.url === 'https://media.example/clip.m3u8' && item.kind === 'hls'));
  assert.ok(results.some((item) => item.url === 'https://other.example/embed/clip' && item.kind === 'embed'));
  assert.ok(!results.some((item) => item.url === 'https://player.example/embed/clip'));
});

it('reports browser verification rather than inventing a video URL', async () => {
  let calls = 0;
  await assert.rejects(fetchHtml('https://article.example/article/abc', async () => {
    calls += 1;
    return new Response('<form method="POST" action="/__pow"><input name="token"></form>', { headers: { 'Content-Type': 'text/html' } });
  }), /ブラウザ確認/);
  assert.equal(calls, 1);
});

it('does not report a substituted article as a successful empty extraction', async () => {
  await assert.rejects(fetchHtml('https://article.example/article/abc', async () => new Response(
    '<html><link rel="stylesheet" href="https://news.wokao.win/style.css"></html>', { headers: { 'Content-Type': 'text/html' } },
  )), /ブラウザ確認/);
});

it('shares one request budget across linked pages and directory redirects and reports partial results', async (t) => {
  let calls = 0;
  const html = Array.from({ length: 20 }, (_, i) => row(`file${i}.mp4`, `row${i}`)).join('');
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls += 1;
    const parsed = new URL(url);
    if (parsed.pathname.startsWith('/d/')) return new Response(html, { headers: { 'Content-Type': 'text/html' } });
    if (parsed.pathname.startsWith('/go/')) return new Response(null, { status: 302, headers: { Location: `/lp/${calls}.html` } });
    return new Response(`<video src="https://media.example/${calls}.mp4"></video>`, { headers: { 'Content-Type': 'text/html' } });
  });
  const response = await onRequestPost({ request: new Request('https://tool.example/api/extract', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://directory.example/d/1234' }),
  }) });
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(calls, 40);
  assert.ok(payload.count > 0 && payload.count < 20);
  assert.equal(payload.warnings.length, 1);
});

it('enforces the fetch budget even when requests are concurrent', async () => {
  let calls = 0;
  const budget = createExtractionFetch(async () => { calls += 1; return new Response('ok'); }, 3);
  await Promise.allSettled(Array.from({ length: 10 }, () => budget.fetch('https://example.com/')));
  assert.equal(calls, 3);
  assert.equal(budget.limited, true);
});

it('collects videos from folders inside a short link, including nested folders and later pages', async () => {
  const requests = [];
  const video = (name) => ({ landingPage: `v${name}`, isFolder: 0, title: name, m3u8Url: `https://media.example/${name}.m3u8` });
  const folder = (id, nested) => (nested ? { netDiskInfo: { isFolder: '1', landingPage: id, name: id } } : { isFolder: true, landingPage: id, name: id });
  const lists = {
    Root12: { 1: [folder('FoldA1'), video('top'), folder('FoldB2', true)] },
    FoldA1: { 1: [video('a1'), folder('Deep34'), folder('Root12')], 2: [video('a2')] },
    FoldB2: { 1: [video('b1')] },
    Deep34: { 1: [video('deep'), folder('FoldA1')] },
  };
  const fetchImpl = async (input) => {
    const { pathname, searchParams } = new URL(input);
    requests.push(`${pathname.split('/').at(-1)} ${searchParams.get('externalLinks')} ${searchParams.get('domain')} ${searchParams.get('pageNo') || ''}`.trim());
    if (searchParams.get('domain') !== 'mirror.example') return Response.json({ code: 1004004004, data: null });
    if (pathname.endsWith('getInfo')) return Response.json({ code: 0, data: { info: {
      netDiskInfo: { isFolder: true, name: 'folder' }, extraInfo: { externalLinks: 'Channel9' } } } });
    const link = searchParams.get('externalLinks');
    return Response.json({ code: 0, data: { list: lists[link]?.[searchParams.get('pageNo')] || [], total: link === 'FoldA1' ? 21 : 3 } });
  };
  const results = await extractKnownProviderUrls('https://cdn.mirror.example/Root12', fetchImpl);
  assert.deepEqual(results.map((item) => item.title), ['top', 'a1', 'a2', 'b1', 'deep']);
  assert.deepEqual(results.map((item) => item.folder), [undefined, 'FoldA1', 'FoldA1', 'FoldB2', 'FoldA1 / Deep34']);
  assert.equal(results.at(-1).sourcePage, 'https://cdn.mirror.example/vdeep');
  assert.deepEqual(requests.slice(0, 2), ['getInfo Root12 cdn.mirror.example', 'getInfo Root12 mirror.example']);
  // Every list is read once, and folders that point back do not loop.
  assert.equal(requests.length, 2 + 5);
  assert.equal(new Set(requests).size, requests.length);

  // With few requests left, every folder still gets its first page before anyone's second.
  requests.length = 0;
  const budget = createExtractionFetch(fetchImpl, 6);
  const partial = await extractKnownProviderUrls('https://cdn.mirror.example/Root12', budget.fetch);
  assert.deepEqual(partial.map((item) => item.title), ['top', 'a1', 'b1', 'deep']);
  assert.equal(budget.limited, true);
});
