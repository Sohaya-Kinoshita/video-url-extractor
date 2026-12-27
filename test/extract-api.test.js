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

it("retries the input page once when the first request returns 520 or times out", async (t) => {
  const failures = {
    "HTTP 520": () => new Response(null, { status: 520 }),
    timeout: () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); },
  };

  for (const [name, fail] of Object.entries(failures)) {
    await t.test(name, async (t) => {
      const upstream = t.mock.method(globalThis, "fetch", async () => {
        if (upstream.mock.callCount() === 0) return fail();
        return new Response('<video src="https://media.example/clip.mp4"></video>', {
          headers: { "Content-Type": "text/html" },
        });
      });

      const response = await extractTestPage();
      assert.equal(response.status, 200);
      assert.equal((await response.json()).results[0].url, "https://media.example/clip.mp4");
      assert.equal(upstream.mock.callCount(), 2);
    });
  }
});

it("returns a Japanese 504 when the input page still times out during the retry", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => {
    if (upstream.mock.callCount() === 0) {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    return new Response(new ReadableStream({
      start(controller) { controller.error(new DOMException("The operation was aborted", "AbortError")); },
    }), { headers: { "Content-Type": "text/html" } });
  });

  const response = await extractTestPage();
  assert.equal(response.status, 504);
  assert.match((await response.json()).error, /応答が時間内に完了しませんでした/);
  assert.equal(upstream.mock.callCount(), 2);
});

it("does not immediately retry a 520 with a Retry-After header", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, {
    status: 520,
    headers: { "Retry-After": "60" },
  }));

  const response = await extractTestPage({ diagnostics: true });
  assert.equal(response.status, 502);
  const payload = await response.json();
  assert.match(payload.error, /HTTP 520/);
  assert.equal(payload.diagnostics[0].status, 520);
  assert.equal(payload.diagnostics[0].responseHeaders['retry-after'], '60');
  assert.equal(upstream.mock.callCount(), 1);
});

it("rejects submitted HTML without making an upstream request", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected fetch"); });
  const response = await extractTestPage({ html: '<html><video src="./clip.mp4"></video></html>' });

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /ページURLだけ/);
  assert.equal(upstream.mock.callCount(), 0);
});

function extractTestPage(body = {}) {
  return onRequestPost({
    request: new Request("https://extractor.example.com/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://page.example/watch/clip", ...body }),
    }),
  });
}

it("explains why Gofile returned no videos and asks it only once", async (t) => {
  const url = "https://gofile.io/d/AbCd1234";
  const extract = async (status, body) => {
    const requests = [];
    const mock = t.mock.method(globalThis, "fetch", async (input) => {
      const { hostname, pathname } = new URL(input);
      requests.push(pathname);
      if (hostname === "api.gofile.io") {
        return pathname === "/accounts" ? Response.json({ status: "ok", data: { token: "guest" } }) : Response.json({ status: body, data: {} }, { status });
      }
      return new Response('<a href="#page">Skip</a>', { headers: { "Content-Type": "text/html" } });
    });
    const response = await onRequestPost({ request: new Request("https://extractor.example.com/api/extract", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) }) });
    mock.mock.restore();
    assert.equal(requests.filter((path) => path === "/contents/AbCd1234").length, 1);
    return (await response.json()).warnings;
  };
  assert.match((await extract(401, "error-notPremium"))[0], /許可していない/);
  assert.match((await extract(429, "error-rateLimit"))[0], /時間をおいて/);
  assert.match((await extract(404, "error-notFound"))[0], /見つかりません/);
  assert.deepEqual(await extract(200, "ok"), []);
});
