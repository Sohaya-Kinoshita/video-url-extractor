import assert from "node:assert/strict";
import { it } from "node:test";

import { extractVideoUrls } from "../src/extractor.js";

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
