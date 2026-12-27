const readyDatabases = new WeakSet();

export const UNREACHABLE_DAYS_LIMIT = 5;

const historySchema = {
  history_page_titles: `CREATE TABLE IF NOT EXISTS history_page_titles (
    page_url TEXT PRIMARY KEY, title TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  opened_video_history: `CREATE TABLE IF NOT EXISTS opened_video_history (
    id INTEGER PRIMARY KEY, source_page TEXT NOT NULL, url TEXT NOT NULL,
    title TEXT NOT NULL, kind TEXT NOT NULL, opened_at TEXT NOT NULL, UNIQUE (source_page, url)
  )`,
  opened_video_history_order: `CREATE INDEX IF NOT EXISTS opened_video_history_order
    ON opened_video_history (opened_at DESC, id DESC)`,
  exploration_totals: `CREATE TABLE IF NOT EXISTS exploration_totals (
    input_url TEXT PRIMARY KEY, page_url TEXT NOT NULL, search_count INTEGER NOT NULL,
    result_count INTEGER NOT NULL, scanned_page_count INTEGER NOT NULL, thumbnail_url TEXT NOT NULL,
    first_at TEXT NOT NULL, latest_at TEXT NOT NULL
  )`,
  opened_video_stats: `CREATE TABLE IF NOT EXISTS opened_video_stats (
    source_page TEXT NOT NULL, url TEXT NOT NULL, open_count INTEGER NOT NULL,
    thumbnail_url TEXT NOT NULL, display_index INTEGER, PRIMARY KEY (source_page, url)
  )`,
  opened_video_favorites: `CREATE TABLE IF NOT EXISTS opened_video_favorites (
    source_page TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY (source_page, url)
  )`,
  opened_video_checks: `CREATE TABLE IF NOT EXISTS opened_video_checks (
    source_page TEXT NOT NULL, url TEXT NOT NULL, status TEXT NOT NULL, http_status INTEGER, message TEXT NOT NULL,
    checked_at TEXT NOT NULL, unreachable_days INTEGER NOT NULL, last_day TEXT NOT NULL, PRIMARY KEY (source_page, url)
  )`,
  exploration_checks: `CREATE TABLE IF NOT EXISTS exploration_checks (
    input_url TEXT PRIMARY KEY, status TEXT NOT NULL, http_status INTEGER, message TEXT NOT NULL, checked_at TEXT NOT NULL
  )`,
  exploration_unreachable: `CREATE TABLE IF NOT EXISTS exploration_unreachable (
    input_url TEXT PRIMARY KEY, days INTEGER NOT NULL, last_day TEXT NOT NULL
  )`,
  saved_video_titles: `CREATE TABLE IF NOT EXISTS saved_video_titles (
    url TEXT PRIMARY KEY, title TEXT NOT NULL
  )`,
};

export async function ensureHistoryDetails(db) {
  if (readyDatabases.has(db)) return;

  // These additions leave existing history intact and are safe to run concurrently.
  const names = Object.keys(historySchema);
  const { results } = await db.prepare(`SELECT name FROM sqlite_master
    WHERE name IN (${names.map(() => '?').join(', ')})`).bind(...names).all();
  const existing = new Set(results.map((row) => row.name));
  for (const name of names) {
    if (!existing.has(name)) await db.prepare(historySchema[name]).run();
  }
  readyDatabases.add(db);
}

export async function recordExploration(db, { inputUrl, pageUrl, title, thumbnailUrl, count, scannedPageCount, time, searches = 1 }) {
  await ensureHistoryDetails(db);
  const record = db.prepare(`INSERT INTO exploration_totals
    (input_url, page_url, search_count, result_count, scanned_page_count, thumbnail_url, first_at, latest_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (input_url) DO UPDATE SET
      search_count = exploration_totals.search_count + excluded.search_count,
      page_url = CASE WHEN excluded.latest_at >= exploration_totals.latest_at THEN excluded.page_url ELSE exploration_totals.page_url END,
      result_count = CASE WHEN excluded.latest_at >= exploration_totals.latest_at THEN excluded.result_count ELSE exploration_totals.result_count END,
      scanned_page_count = CASE WHEN excluded.latest_at >= exploration_totals.latest_at THEN excluded.scanned_page_count ELSE exploration_totals.scanned_page_count END,
      thumbnail_url = CASE WHEN excluded.latest_at >= exploration_totals.latest_at OR exploration_totals.thumbnail_url = ''
        THEN COALESCE(NULLIF(excluded.thumbnail_url, ''), exploration_totals.thumbnail_url) ELSE exploration_totals.thumbnail_url END,
      first_at = MIN(exploration_totals.first_at, excluded.first_at),
      latest_at = MAX(exploration_totals.latest_at, excluded.latest_at)`)
    .bind(inputUrl, pageUrl, searches, count, scannedPageCount, thumbnailUrl, time, time);
  // Finding videos again shows a hidden page and ends its run of days without them.
  const reached = count > 0 ? [setUnreachableDays(db, inputUrl, 0, ''),
    db.prepare("DELETE FROM exploration_checks WHERE input_url = ? AND status <> 'available'").bind(inputUrl)] : [];
  if (!title) {
    await db.batch([record, ...reached]);
    return;
  }
  const rememberTitle = db.prepare(`INSERT INTO history_page_titles (page_url, title, updated_at) VALUES (?, ?, ?)
    ON CONFLICT (page_url) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at
    WHERE excluded.updated_at >= history_page_titles.updated_at`).bind(pageUrl, title, time);
  await db.batch([record, ...reached, rememberTitle]);
}

const CLOUD_SIGNATURE = /^(x-amz-|x-goog-)/i;
const FILE_SIGNATURE = new Set(['awsaccesskeyid', 'googleaccessid', 'key-pair-id', 'policy', 'signature', 'sig', 'sign',
  'token', 'expires', 'expire', 'exp', 'e', 'st', 'md5', 'hash', 'hmac', 'hdnts', 'hdnea', 'hdntl', 'auth_key', 'verify']);
const AZURE_SIGNATURE = new Set(['sv', 'ss', 'srt', 'sr', 'sp', 'se', 'spr', 'sip', 'skoid', 'sktid', 'skt', 'ske', 'sks', 'skv']);

// Identifies a URL without its signature. This is only a comparison key; the signed URL is what gets opened.
export function unsignedUrl(value) {
  if (!value) return '';
  const url = new URL(value);
  // Generic names such as "token" may select the video unless the path already names a media file.
  const mediaFile = /\.(mp4|m4v|mov|webm|mkv|avi|m3u8|ts)$/i.test(url.pathname);
  const azure = url.searchParams.has('sig') && url.searchParams.has('sv');
  for (const name of new Set(url.searchParams.keys())) {
    const key = name.toLowerCase();
    if (CLOUD_SIGNATURE.test(key) || (mediaFile && (FILE_SIGNATURE.has(key) || (azure && AZURE_SIGNATURE.has(key))))) {
      url.searchParams.delete(name);
    }
  }
  // A fragment such as #t=0.1 only sets where a file starts playing. Embedded players may route by it.
  if (mediaFile) url.hash = '';
  url.searchParams.sort();
  return url.href;
}

// Statements that fold rows for older signatures of a video into its current row. Run them after recording the open.
export async function mergeOlderSignatures(db, { sourcePage, url, title }) {
  const path = url.split(/[?#]/)[0];
  const { results } = await db.prepare(`SELECT id, source_page, url, title FROM opened_video_history
    WHERE (url = ? OR substr(url, 1, length(?) + 1) IN (? || '?', ? || '#')) AND NOT (source_page = ? AND url = ?)
    ORDER BY id DESC`).bind(path, path, path, path, sourcePage, url).all();
  const key = unsignedUrl(url);
  const sourceKey = unsignedUrl(sourcePage);
  const older = results.filter((row) => unsignedUrl(row.url) === key && unsignedUrl(row.source_page) === sourceKey
    && (!title || !row.title || row.title === title)).slice(0, 8);
  return older.flatMap((row) => [
    db.prepare(`INSERT INTO opened_video_stats (source_page, url, open_count, thumbnail_url, display_index)
      SELECT ?, ?, COALESCE(d.open_count, 1), COALESCE(d.thumbnail_url, ''), d.display_index
      FROM opened_video_history o LEFT JOIN opened_video_stats d ON d.source_page = o.source_page AND d.url = o.url
      WHERE o.id = ? AND o.source_page = ? AND o.url = ?
      ON CONFLICT (source_page, url) DO UPDATE SET open_count = opened_video_stats.open_count + excluded.open_count,
        thumbnail_url = COALESCE(NULLIF(opened_video_stats.thumbnail_url, ''), excluded.thumbnail_url),
        display_index = COALESCE(opened_video_stats.display_index, excluded.display_index)`)
      .bind(sourcePage, url, row.id, row.source_page, row.url),
    db.prepare('DELETE FROM opened_video_stats WHERE source_page = ? AND url = ?').bind(row.source_page, row.url),
    db.prepare(`INSERT OR IGNORE INTO opened_video_favorites (source_page, url)
      SELECT ?, ? FROM opened_video_favorites WHERE source_page = ? AND url = ?`).bind(sourcePage, url, row.source_page, row.url),
    db.prepare('DELETE FROM opened_video_favorites WHERE source_page = ? AND url = ?').bind(row.source_page, row.url),
    db.prepare('DELETE FROM opened_video_checks WHERE source_page = ? AND url = ?').bind(row.source_page, row.url),
    db.prepare('DELETE FROM opened_video_history WHERE id = ? AND source_page = ? AND url = ?').bind(row.id, row.source_page, row.url),
    // Keep the earliest id so the page keeps its place in display order.
    db.prepare(`UPDATE opened_video_history SET title = COALESCE(NULLIF(title, ''), ?), id = MIN(id, ?)
      WHERE source_page = ? AND url = ?`).bind(row.title, row.id, sourcePage, url),
  ]);
}

// Vidly stores each video's preview beside its playlist, so history can show one that was never recorded.
export function inferThumbnailUrl(value) {
  try {
    const url = new URL(value);
    const folder = url.pathname.match(/^\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/(?=[^/]+\.(?:m3u8|mp4)$)/i)?.[0];
    return url.protocol === 'https:' && url.host === 'vid.vidly.me' && folder ? `${url.origin}${folder}thumbnail.jpg` : '';
  } catch { return ''; }
}

export async function findExploration(db, url) {
  await ensureHistoryDetails(db);
  const row = await db.prepare(`SELECT MAX(time) AS latest_at, MAX(count) AS previous_count, EXISTS (SELECT 1 FROM analysis_favorites WHERE url = ?) AS starred
    FROM (SELECT created_at AS time, result_count AS count FROM extraction_history WHERE input_url = ?
      UNION ALL SELECT latest_at, result_count FROM exploration_totals WHERE input_url = ?)`).bind(url, url, url).first();
  return row?.latest_at ? { latestAt: row.latest_at, previousCount: row.previous_count, starred: !!row.starred } : null;
}

function setUnreachableDays(db, url, days, lastDay) {
  return db.prepare(`INSERT INTO exploration_unreachable (input_url, days, last_day) VALUES (?, ?, ?)
    ON CONFLICT (input_url) DO UPDATE SET days = excluded.days, last_day = excluded.last_day`).bind(url, days, lastDay);
}

const japaneseDay = (time) => new Date(Date.parse(time) + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

// Counts the separate days (Japan time) in a row on which the page's videos could not be viewed.
export async function countUnreachableDays(db, url, check) {
  if (check.status === 'available') {
    await setUnreachableDays(db, url, 0, '').run();
    return 0;
  }
  const today = japaneseDay(check.checkedAt);
  let previous = await db.prepare('SELECT days, last_day FROM exploration_unreachable WHERE input_url = ?').bind(url).first();
  if (!previous?.days) {
    // Checks made before days were counted still count as one.
    const last = await db.prepare('SELECT checked_at FROM exploration_checks WHERE input_url = ? AND status <> \'available\'').bind(url).first();
    previous = last ? { days: 1, last_day: japaneseDay(last.checked_at) } : { days: 0, last_day: '' };
  }
  const days = previous.last_day === today ? previous.days : previous.days + 1;
  await setUnreachableDays(db, url, days, today).run();
  return days;
}

export async function findOpenedVideo(db, sourcePage, url) {
  await ensureHistoryDetails(db);
  const row = await db.prepare(`SELECT kind, EXISTS (SELECT 1 FROM opened_video_favorites f
      WHERE f.source_page = o.source_page AND f.url = o.url) AS starred
    FROM opened_video_history o WHERE source_page = ? AND url = ?`).bind(sourcePage, url).first();
  return row && { kind: row.kind, starred: !!row.starred };
}

// Returns the separate days (Japan time) in a row on which the video could not be viewed.
export async function recordOpenedVideoCheck(db, sourcePage, url, check) {
  const today = japaneseDay(check.checkedAt);
  const previous = await db.prepare('SELECT unreachable_days, last_day FROM opened_video_checks WHERE source_page = ? AND url = ?')
    .bind(sourcePage, url).first();
  const days = check.status === 'available' ? 0
    : previous?.unreachable_days ? previous.unreachable_days + (previous.last_day === today ? 0 : 1) : 1;
  await db.prepare(`INSERT OR REPLACE INTO opened_video_checks
    (source_page, url, status, http_status, message, checked_at, unreachable_days, last_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(sourcePage, url, check.status, check.httpStatus ?? null, check.message, check.checkedAt, days, today).run();
  return days;
}

export async function deleteOpenedVideo(db, sourcePage, url) {
  await db.batch([
    ...['opened_video_stats', 'opened_video_favorites', 'opened_video_checks', 'opened_video_history'].map((table) =>
      db.prepare(`DELETE FROM ${table} WHERE source_page = ? AND url = ?`).bind(sourcePage, url)),
    db.prepare(`DELETE FROM history_page_titles WHERE page_url = ?
      AND NOT EXISTS (SELECT 1 FROM opened_video_history WHERE source_page = history_page_titles.page_url)
      AND NOT EXISTS (SELECT 1 FROM exploration_totals e WHERE e.page_url = history_page_titles.page_url)
      AND NOT EXISTS (SELECT 1 FROM extraction_history h WHERE h.page_url = history_page_titles.page_url)`).bind(sourcePage),
  ]);
}

export async function recordPageCheck(db, url, check) {
  await db.prepare(`INSERT INTO exploration_checks (input_url, status, http_status, message, checked_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (input_url) DO UPDATE SET status = excluded.status, http_status = excluded.http_status,
      message = excluded.message, checked_at = excluded.checked_at`)
    .bind(url, check.status, check.httpStatus ?? null, check.message, check.checkedAt).run();
}

export async function deleteExploration(db, url) {
  await db.batch([
    db.prepare(`DELETE FROM history_page_titles WHERE page_url IN (
        SELECT page_url FROM extraction_history WHERE input_url = ?
        UNION SELECT page_url FROM exploration_totals WHERE input_url = ?
      ) AND NOT EXISTS (SELECT 1 FROM opened_video_history WHERE source_page = history_page_titles.page_url)
      AND NOT EXISTS (SELECT 1 FROM exploration_totals e WHERE e.page_url = history_page_titles.page_url AND e.input_url <> ?)
      AND NOT EXISTS (SELECT 1 FROM extraction_history h WHERE h.page_url = history_page_titles.page_url AND h.input_url <> ?)`)
      .bind(url, url, url, url),
    db.prepare('DELETE FROM extraction_history WHERE input_url = ?').bind(url),
    db.prepare('DELETE FROM exploration_totals WHERE input_url = ?').bind(url),
    db.prepare('DELETE FROM exploration_checks WHERE input_url = ?').bind(url),
    db.prepare('DELETE FROM exploration_unreachable WHERE input_url = ?').bind(url),
    db.prepare('DELETE FROM analysis_favorites WHERE url = ?').bind(url),
  ]);
}
