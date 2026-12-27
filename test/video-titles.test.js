import assert from "node:assert/strict";
import { it } from "node:test";

import { explorePage } from "../src/explore.js";
import { createExtractionFetch, extractVideoUrls } from "../src/extractor.js";

const pageUrl = "https://media.example/videos/";

it("associates explicit titles and single-player captions with the corresponding media", () => {
  const html = `
    <figure>
      <video title="第1話 > 前編"><source src="first.mp4"></video>
      <figcaption>補足説明</figcaption>
    </figure>
    <figure>
      <figcaption>第2話 &amp; <em>特典</em></figcaption>
      <video><source src="second.mp4"><source src="second.webm"></video>
    </figure>
    <video src="third.mp4"></video>
    <h2>近くにある見出し</h2>
    <iframe src="https://player.example/embed/clip" title="Video player"></iframe>`;
  const titles = Object.fromEntries(extractVideoUrls(html, pageUrl).map(({ url, title }) => [url, title]));

  assert.deepEqual(titles, {
    [`${pageUrl}first.mp4`]: "第1話 > 前編",
    [`${pageUrl}second.mp4`]: "第2話 & 特典",
    [`${pageUrl}second.webm`]: "第2話 & 特典",
    [`${pageUrl}third.mp4`]: undefined,
    "https://player.example/embed/clip": undefined,
  });
});

it("omits an ambiguous caption and preserves titles found on a duplicate media tag", () => {
  const html = `
    <figure>
      <video src="first.mp4"></video>
      <video src="second.mp4"></video>
      <figcaption>2本の動画</figcaption>
    </figure>
    <video src="second.mp4" data-video-title="第2話"></video>`;
  const titles = Object.fromEntries(extractVideoUrls(html, pageUrl).map(({ url, title }) => [url, title]));

  assert.deepEqual(titles, {
    [`${pageUrl}first.mp4`]: undefined,
    [`${pageUrl}second.mp4`]: "第2話",
  });
});

it('lists a video once when a player adds a start position to its URL', () => {
  const results = extractVideoUrls(`<video src="https://media.example/a.mp4#t=0.1" poster="/a.jpg"></video>
    <a href="//media.example/a.mp4">download</a><script>const file = "https://media.example/a.mp4?id=1#t=5";</script>
    <iframe src="https://player.example/#/embed/1"></iframe>`, 'https://page.example/a');
  assert.deepEqual(results.map((item) => item.url).sort(),
    ['https://media.example/a.mp4', 'https://media.example/a.mp4?id=1', 'https://player.example/#/embed/1']);
});

it('reads names and previews from a video list embedded in the page', () => {
  const results = extractVideoUrls(`<style>.a{color:red}</style><script>const CONFIG = {"caption":"配布ページ","media":[
    {"type":"video","file":"https://media.example/1/playlist.m3u8","thumbnail":"https://media.example/1/t.jpg","name":"動画121.mp4"},
    {"type":"video","file":"https:\\/\\/media.example\\/2.mp4","title":"第2話","name":"b.mp4"}]};</script>`, 'https://page.example/a');
  assert.deepEqual(results.map(({ url, title, thumbnailUrl }) => [url, title, thumbnailUrl]), [
    ['https://media.example/1/playlist.m3u8', '動画121.mp4', 'https://media.example/1/t.jpg'],
    ['https://media.example/2.mp4', '第2話', undefined],
  ]);
});

it('uses the page title only when the page has a single untitled video', async () => {
  const explore = async (body, title = '夏の動画') => (await explorePage('https://page.example/watch/a', createExtractionFetch(async () =>
    new Response(`<head><title>${title}</title></head><body>${body}</body>`, { headers: { 'Content-Type': 'text/html' } })))).results.map((item) => item.title);
  assert.deepEqual(await explore('<video src="/a.mp4"></video>'), ['夏の動画']);
  assert.deepEqual(await explore('<video src="/a.mp4" title="前編"></video>'), ['前編']);
  assert.deepEqual(await explore('<video src="/a.mp4"></video><video src="/b.mp4"></video>'), [undefined, undefined]);
  assert.deepEqual(await explore('<video src="/a.mp4"></video>', 'page.example'), [undefined]);
});
