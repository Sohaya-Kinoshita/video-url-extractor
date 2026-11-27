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
            title: "missing-title.mp4",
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
  assert.ok(payload.results.every((item) =>
    item.sourcePage === "https://video.twimg-image.com/AbC123"));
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
