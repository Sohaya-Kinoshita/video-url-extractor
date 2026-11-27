import assert from 'node:assert/strict';
import { it } from 'node:test';
import { checkVideoLink } from '../src/link-check.js';

it('checks a small prefix of signed video URLs with GET and cancels ignored ranges', async () => {
  const url = 'https://media.example/movie.mp4?key=a%2Bb&expires=123';
  let cancelled = false;
  const result = await checkVideoLink(url, async (target, options) => {
    assert.equal(target, url);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Range, 'bytes=0-1023');
    assert.ok(options.signal);
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(65536)); },
      cancel() { cancelled = true; },
    }), { headers: { 'Content-Type': 'video/mp4' } });
  });
  assert.equal(result.status, 'available');
  assert.equal(result.httpStatus, 200);
  assert.ok(result.checkedAt);
  assert.equal(cancelled, true);
});

it('distinguishes missing media from forbidden, server errors, HTML challenges and network failures', async () => {
  for (const status of [404, 410, 401, 403, 429, 500, 503]) {
    const result = await checkVideoLink('https://media.example/a.mp4', async () => new Response('', { status }));
    assert.equal(result.status, [404, 410].includes(status) ? 'dead' : 'unknown');
  }
  for (const body of ['<!doctype html><html>challenge</html>', '', '{"error":"expired"}']) {
    const result = await checkVideoLink('https://media.example/a.mp4', async () => new Response(body, { headers: { 'Content-Type': 'video/mp4' } }));
    assert.equal(result.status, 'unknown');
  }
  assert.equal((await checkVideoLink('https://media.example/a.mp4', async () => { throw new Error('offline'); })).status, 'unknown');
});

it('recognizes HLS and video file signatures and validates each redirect', async () => {
  assert.equal((await checkVideoLink('https://media.example/a.m3u8', async () => new Response('#EXTM3U\n#EXTINF:3,\na.ts\n'))).status, 'available');
  assert.equal((await checkVideoLink('https://media.example/a.mp4', async () => new Response(new Uint8Array([0,0,0,20,102,116,121,112])))).status, 'available');
  let calls = 0;
  const redirected = await checkVideoLink('https://media.example/a.mp4', async () => {
    calls++;
    return new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/metadata' } });
  });
  assert.equal(redirected.status, 'unknown');
  assert.equal(calls, 1);
  const locations = [];
  const result = await checkVideoLink('https://media.example/a.mp4', async (target) => {
    locations.push(target);
    return locations.length === 1 ? new Response(null, { status: 307, headers: { Location: '/new.mp4?key=a%2Bb' } })
      : new Response('video', { status: 206, headers: { 'Content-Type': 'video/mp4' } });
  });
  assert.equal(result.status, 'available');
  assert.deepEqual(locations, ['https://media.example/a.mp4', 'https://media.example/new.mp4?key=a%2Bb']);
  for (const url of ['http://127.0.0.2/a.mp4', 'http://[::1]/a.mp4', 'http://[::ffff:127.0.0.1]/a.mp4', 'file:///a.mp4', 'https://user:password@media.example/a.mp4']) {
    await assert.rejects(checkVideoLink(url, () => { throw new Error('Must not fetch'); }), { status: 400 });
  }
});
