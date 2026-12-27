import { validatePageUrl } from './extractor.js';

function publicUrl(value) {
  const url = new URL(validatePageUrl(value));
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (url.username || url.password || host.endsWith('.local') || host.endsWith('.internal') ||
    /^(?:0\.|127\.|169\.254\.|224\.|240\.)/.test(host) ||
    (host.includes(':') && !/^[23][0-9a-f]{3}:/.test(host))) {
    throw Object.assign(new Error('公開WebページのURLを指定してください。'), { status: 400 });
  }
  return url.href;
}

// Fetch only a small prefix, including for servers that ignore Range.
async function prefix(response) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const bytes = new Uint8Array(1024);
  let length = 0;
  try {
    while (length < bytes.length) {
      const { value, done } = await reader.read();
      if (done) break;
      const part = value.subarray(0, bytes.length - length);
      bytes.set(part, length);
      length += part.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  return bytes.subarray(0, length);
}

// An embedded player is a page of its own, so any successful response counts for it.
export async function checkVideoLink(value, fetchImpl = fetch, { embed = false } = {}) {
  let target = publicUrl(value);
  const signal = AbortSignal.timeout(10000);
  const result = (status, message, httpStatus = null) => ({ status, message, httpStatus, checkedAt: new Date().toISOString() });
  try {
    for (let redirects = 0; redirects <= 5; redirects++) {
      const response = await fetchImpl(target, { method: 'GET', redirect: 'manual', signal,
        headers: { Range: 'bytes=0-1023', Accept: 'video/*,application/vnd.apple.mpegurl,application/octet-stream,*/*' } });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('Location');
        if (!location || redirects === 5) return result('unknown', '転送先を確認できません。', response.status);
        target = publicUrl(new URL(location, target).href);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        return [404, 410].includes(response.status)
          ? result('dead', '動画が見つかりません。', response.status)
          : result('unknown', 'アクセス制限または配信元のエラーで確認できません。', response.status);
      }
      if (embed) {
        await response.body?.cancel();
        return result('available', '再生ページの応答を確認しました。', response.status);
      }
      const bytes = await prefix(response);
      const text = new TextDecoder().decode(bytes).trimStart();
      const mime = (response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
      const signature = String.fromCharCode(...bytes.subarray(4, 8));
      const media = /^video\//.test(mime) || /^#EXTM3U(?:\s|$)/.test(text) ||
        ['ftyp', 'moov', 'mdat'].includes(signature) ||
        (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3);
      if (bytes.length && media && !/^(?:<!doctype\s+html|<html|<\?xml|\{)/i.test(text)) {
        return result('available', '動画データ／配信リストの応答を確認しました。', response.status);
      }
      return result('unknown', '応答はありますが、動画データを確認できません。', response.status);
    }
  } catch (error) {
    return result('unknown', error.status === 400 ? '公開されていない転送先のため確認できません。' :
      signal.aborted ? '確認がタイムアウトしました。' : '通信に失敗しました。時間をおいて再確認してください。');
  }
}
