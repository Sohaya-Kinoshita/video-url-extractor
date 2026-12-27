const readyDatabases = new WeakSet();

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

export async function recordExploration(db, { inputUrl, pageUrl, title, thumbnailUrl, count, scannedPageCount, time }) {
  await ensureHistoryDetails(db);
  const record = db.prepare(`INSERT INTO exploration_totals
    (input_url, page_url, search_count, result_count, scanned_page_count, thumbnail_url, first_at, latest_at)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?) ON CONFLICT (input_url) DO UPDATE SET
      search_count = exploration_totals.search_count + 1,
      page_url = CASE WHEN excluded.latest_at >= exploration_totals.latest_at THEN excluded.page_url ELSE exploration_totals.page_url END,
      result_count = CASE WHEN excluded.latest_at >= exploration_totals.latest_at THEN excluded.result_count ELSE exploration_totals.result_count END,
      scanned_page_count = CASE WHEN excluded.latest_at >= exploration_totals.latest_at THEN excluded.scanned_page_count ELSE exploration_totals.scanned_page_count END,
      thumbnail_url = CASE WHEN excluded.latest_at >= exploration_totals.latest_at OR exploration_totals.thumbnail_url = ''
        THEN COALESCE(NULLIF(excluded.thumbnail_url, ''), exploration_totals.thumbnail_url) ELSE exploration_totals.thumbnail_url END,
      first_at = MIN(exploration_totals.first_at, excluded.first_at),
      latest_at = MAX(exploration_totals.latest_at, excluded.latest_at)`)
    .bind(inputUrl, pageUrl, count, scannedPageCount, thumbnailUrl, time, time);
  if (!title) {
    await record.run();
    return;
  }
  const rememberTitle = db.prepare(`INSERT INTO history_page_titles (page_url, title, updated_at) VALUES (?, ?, ?)
    ON CONFLICT (page_url) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at
    WHERE excluded.updated_at >= history_page_titles.updated_at`).bind(pageUrl, title, time);
  await db.batch([record, rememberTitle]);
}
