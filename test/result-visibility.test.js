import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { it } from 'node:test';

// Minimal DOM for exercising the actual page scripts and their async actions.
class Element {
  constructor() {
    this.children = [];
    this.events = new Map();
    this.attributes = new Map();
    this.className = '';
    this.disabled = false;
    this.classList = {
      add: (value) => { this.className += ` ${value}`; },
      remove: (value) => { this.className = this.className.split(' ').filter((part) => part !== value).join(' '); },
      toggle: () => {},
    };
  }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  prepend(node) { node.parent = this; this.children.unshift(node); }
  appendChild(node) { this.append(node); }
  remove() { this.parent.children = this.parent.children.filter((node) => node !== this); this.parent = null; }
  set innerHTML(value) { assert.equal(value, ''); for (const node of this.children) node.parent = null; this.children = []; }
  get childElementCount() { return this.children.length; }
  get isConnected() { return this.connected || !!this.parent?.isConnected; }
  addEventListener(name, handler) { this.events.set(name, handler); }
  focus() {}
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  querySelectorAll(selector) {
    const found = [];
    for (const child of this.children) {
      if (child.className.split(' ').includes(selector.slice(1))) found.push(child);
      found.push(...child.querySelectorAll(selector));
    }
    return found;
  }
}

function page(kind, items, checks, initialTemporary, clipboardText, confirm) {
  const elements = new Map();
  const document = {
    createElement: () => new Element(),
    querySelector: (selector) => {
      if (!elements.has(selector)) { const element = new Element(); element.connected = true; elements.set(selector, element); }
      return elements.get(selector);
    },
  };
  let temporary = initialTemporary || { inputUrl: 'https://page.example/watch', results: structuredClone(items) };
  const calls = [];
  const extracted = [];
  const opened = [];
  const storage = {
    api: async (path, options) => {
      calls.push(path);
      if (path === '/api/history') {
        opened.push(structuredClone(options.body));
        return { ok: true };
      }
      if (path === '/api/extract') {
        extracted.push(structuredClone(options.body));
        return { pageUrl: options.body.url, results: structuredClone(items), historySaved: true };
      }
      assert.equal(path, '/api/check-link', 'Visibility must not delete or change saved videos');
      return { check: { status: checks[options.body.url], checkedAt: new Date().toISOString() } };
    },
    readTemporaryExtraction: () => structuredClone(temporary),
    saveTemporaryExtraction: (value) => { temporary = structuredClone(value); },
    readSavedVideos: async () => ({ items: structuredClone(items), cursor: null }),
    localImportNeeded: () => false,
    deleteSavedVideo: async (url) => { calls.push(`delete ${url}`); },
    openUrl: (url) => { calls.push(url); },
    openOriginalUrl: (url) => { calls.push(`tab ${url}`); },
  };
  const context = createContext({ window: { confirm, videoUrlStorage: storage, videoPlayer: { canPlay: (url) => !url.endsWith('.unsupported'), open: ({ url }) => { calls.push(`player ${url}`); } } }, document, URL, URLSearchParams,
    location: { search: '' }, navigator: { clipboard: { readText: async () => clipboardText } }, setTimeout });
  document.querySelector('#page-url').validity = { valid: true };
  for (const file of ['video-actions.js', kind === 'saved' ? 'saved.js' : 'app.js']) {
    runInContext(readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8'), context);
  }
  return { document, calls, extracted, opened, temporary: () => temporary };
}
const items = ['dead', 'available', 'unknown'].map((name) => ({ url: `https://media.example/${name}.mp4`, kind: 'file' }));
const checks = Object.fromEntries(items.map((item, i) => [item.url, ['dead', 'available', 'unknown'][i]]));

it('starts one extraction for each URL pasted from the field or clipboard button', async () => {
  const view = page('extract', [], {}, undefined, ' https://page.example/button ');
  const input = view.document.querySelector('#page-url');
  const form = view.document.querySelector('#extract-form');
  let defaultPrevented = false;
  const extraction = input.events.get('paste')({
    clipboardData: { getData: () => '\nhttps://page.example/native\n' },
    preventDefault() { defaultPrevented = true; },
  });
  assert.equal(defaultPrevented, true);
  assert.equal(input.readOnly, true);
  await form.events.get('submit')({ preventDefault() {} });
  await extraction;
  assert.equal(input.readOnly, false);
  await view.document.querySelector('#paste-button').events.get('click')();
  assert.deepEqual(view.extracted, [{ url: 'https://page.example/native' }, { url: 'https://page.example/button' }]);
});

it('displays a known video title as text and falls back to the URL for untitled videos', async () => {
  const title = '夏の動画 <予告編>';
  const view = page('extract', [{ ...items[0], title }, items[1], { ...items[2], title: '  ' }], {}, { results: [] }, 'https://page.example/watch');
  await view.document.querySelector('#paste-button').events.get('click')();

  const results = view.document.querySelector('#results');
  const [titled, untitled, blankTitle] = results.children;
  const [titleElement] = titled.children[0].children;
  assert.equal(titled.children[0].children.length, 1);
  assert.equal(titleElement.className, 'result-title');
  assert.equal(titleElement.textContent, title);
  assert.equal(untitled.children[0].children[0].textContent, items[1].url);
  assert.equal(blankTitle.children[0].children[0].textContent, items[2].url);
  assert.equal(results.querySelectorAll('.result-title').length, 1);
});

it('names the folder only for videos found inside one', () => {
  const view = page('extract', [items[0], { ...items[1], folder: '旅行 / 夏' }], {});
  const [top, inside] = view.document.querySelector('#results').children;
  assert.equal(top.querySelectorAll('.result-folder').length, 0);
  assert.equal(inside.querySelectorAll('.result-folder')[0].textContent, 'フォルダ: 旅行 / 夏');
});

it('opens the selected video and records its URL, title, and source page in history', () => {
  const item = { ...items[1], title: '夏の記録', sourcePage: 'https://page.example/watch', thumbnailUrl: 'https://media.example/preview.webp' };
  const view = page('extract', [item], {});
  view.document.querySelector('#results').querySelectorAll('.open-button')[0].events.get('click')();
  assert.deepEqual(view.calls, [`player ${item.url}`, '/api/history']);
  assert.deepEqual(view.opened, [{ ...item, displayIndex: 0 }]);
  for (const [other, expected] of [[{ url: 'https://player.example/embed/1', kind: 'embed' }, 'tab https://player.example/embed/1'],
    [{ url: 'https://media.example/a.unsupported', kind: 'file' }, 'tab https://media.example/a.unsupported']]) {
    const otherView = page('extract', [other], {});
    otherView.document.querySelector('#results').querySelectorAll('.open-button')[0].events.get('click')();
    assert.equal(otherView.calls[0], expected);
  }
});

it('offers only play, MP4 for HLS, and remember on extraction results', () => {
  const hls = { url: 'https://media.example/a.m3u8', kind: 'hls' };
  const view = page('extract', [items[0], hls], {});
  const labels = view.document.querySelector('#results').querySelectorAll('.action-group')
    .map((group) => group.children.map((button) => button.textContent));
  assert.deepEqual(labels, [['記憶', '再生'], ['記憶', 'MP4', '再生']]);
  assert.equal(view.document.querySelector('#result-count').textContent, '2件');
  const [, mp4, play] = view.document.querySelector('#results').querySelectorAll('.action-group')[1].children;
  play.events.get('click')();
  mp4.events.get('click')();
  assert.deepEqual(view.calls.filter((call) => call !== '/api/history'), [`player ${hls.url}`, hls.url]);
});

it('shows saved titles and falls back to the URL for untitled videos', async () => {
  const view = page('saved', [{ ...items[0], title: '夏の記録' }, items[1]], {});
  await new Promise(setImmediate);
  const [titled, untitled] = view.document.querySelector('#saved-results').children;
  assert.equal(titled.querySelectorAll('.result-title')[0].textContent, '夏の記録');
  assert.equal(titled.querySelectorAll('.url-text').length, 0);
  assert.equal(untitled.querySelectorAll('.url-text')[0].textContent, items[1].url);
});

it('offers play, star, MP4 for HLS, and a confirmed delete on saved videos', async () => {
  const hls = { url: 'https://media.example/a.m3u8', kind: 'hls', title: '夏の記録' };
  const asked = [];
  let answer = false;
  const view = page('saved', [hls, items[0]], {}, undefined, undefined, (message) => { asked.push(message); return answer; });
  await new Promise(setImmediate);
  const groups = view.document.querySelector('#saved-results').querySelectorAll('.action-group');
  assert.deepEqual(groups.map((group) => group.children.map((button) => button.textContent)),
    [['再生', '☆', 'MP4', '削除'], ['再生', '☆', '削除']]);
  groups[0].children[0].events.get('click')();
  assert.equal(view.calls[0], `player ${hls.url}`);
  groups[0].children[2].events.get('click')();
  assert.equal(view.calls[2], hls.url);
  view.calls.length = 0;
  await groups[0].children[3].events.get('click')();
  assert.deepEqual(asked, ['「夏の記録」を保存リストから削除しますか？']);
  assert.deepEqual(view.calls, []);
  answer = true;
  await groups[0].children[3].events.get('click')();
  assert.deepEqual(view.calls, [`delete ${hls.url}`]);
});

it('keeps dead saved videos visible and never calls a delete API', async () => {
  const view = page('saved', items, checks);
  await new Promise(setImmediate);
  await view.document.querySelector('#check-saved').events.get('click')();
  const results = view.document.querySelector('#saved-results');
  assert.equal(view.calls.length, 3);
  assert.equal(results.childElementCount, 3);
  assert.equal(results.querySelectorAll('.link-status--dead').length, 1);
  assert.equal(view.document.querySelector('#saved-count').textContent, '3件');
});
