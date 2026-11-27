import assert from "node:assert/strict";
import { it } from "node:test";

import { onRequestPost } from "../functions/api/extract.js";

it("returns playback URLs without turning API file names into broken links", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === "https://video.twimg-image.com/AbC123") {
      return new Response("<!doctype html><html></html>", {
        headers: { "Content-Type": "text/html" },
      });
    }

    assert.equal(new URL(url).pathname, "/app-api/flow/land-page/getInfo");
    return Response.json({
      code: 0,
      data: {
        info: {
          netDiskInfo: {
            fileName: "missing.mp4",
            title: "配信タイトル",
            fileUrl: "https://media.example.com/playable.mp4",
            m3u8Url: "https://media.example.com/playlist.m3u8",
          },
        },
      },
    });
  });

  const response = await onRequestPost({
    request: new Request("https://extractor.example.com/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://video.twimg-image.com/AbC123",
      }),
    }),
  });

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.count, 2);
  assert.deepEqual(payload.results.map((item) => item.url), [
    "https://media.example.com/playable.mp4",
    "https://media.example.com/playlist.m3u8",
  ]);
  assert.deepEqual(payload.results.map((item) => item.title), ["配信タイトル", "配信タイトル"]);
  assert.ok(payload.results.every((item) =>
    item.sourcePage === "https://video.twimg-image.com/AbC123"));
});

it("fills title and thumbnail from duplicate linked results without replacing the original source or title", async (t) => {
  const pageUrl = "https://page.example/watch/index";
  const videoUrl = "https://media.example/related.mp4";
  const titledVideoUrl = "https://media.example/original.mp4";
  const thumbnailUrl = "https://media.example/poster.jpg";
  const pages = new Map([
    [pageUrl, `
      <video src="${videoUrl}"></video>
      <video title="元のタイトル" src="${titledVideoUrl}"></video>
      <a href="./with-title">Title page</a>
      <a href="./with-poster">Poster page</a>
    `],
    ["https://page.example/watch/with-title", `
      <video title="リンク先のタイトル" src="${videoUrl}"></video>
      <video title="別のタイトル" src="${titledVideoUrl}"></video>
    `],
    ["https://page.example/watch/with-poster", `<video poster="${thumbnailUrl}" src="${videoUrl}"></video>`],
  ]);
  t.mock.method(globalThis, "fetch", async (url) => {
    const html = pages.get(String(url));
    assert.ok(html, `Unexpected request for ${url}`);
    return new Response(html, { headers: { "Content-Type": "text/html" } });
  });

  const response = await onRequestPost({
    request: new Request("https://extractor.example.com/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: pageUrl }),
    }),
  });

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.count, 2);
  const related = payload.results.find((item) => item.url === videoUrl);
  assert.equal(related.title, "リンク先のタイトル");
  assert.equal(related.thumbnailUrl, thumbnailUrl);
  assert.equal(related.sourcePage, pageUrl);
  assert.equal(payload.results.find((item) => item.url === titledVideoUrl).title, "元のタイトル");
});

it("scans linked pages even when an older client tries to disable it", async (t) => {
  const pageUrl = "https://page.example/watch/index";
  const linkedUrl = "https://page.example/watch/related";
  const videoUrl = "https://media.example/related.mp4";
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.ok([pageUrl, linkedUrl].includes(String(url)));
    const html = String(url) === pageUrl
      ? '<a href="./related">Related video</a>'
      : `<video src="${videoUrl}"></video>`;
    return new Response(html, { headers: { "Content-Type": "text/html" } });
  });

  const response = await onRequestPost({
    request: new Request("https://extractor.example.com/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: pageUrl, scanLinkedPages: false }),
    }),
  });

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.scannedPageCount, 2);
  assert.deepEqual(payload.results.map(({ url, sourcePage }) => [url, sourcePage]), [[videoUrl, linkedUrl]]);
});
