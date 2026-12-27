const readyDatabases = new WeakSet();

export async function ensureHistoryDetails(db) {
  if (readyDatabases.has(db)) return;

  // The original history stays readable during rollout. Concurrent requests can
  // initialize the supplemental schema without changing any existing rows.
  const { results } = await db.prepare(`SELECT name FROM sqlite_master
    WHERE name IN ('history_page_titles', 'opened_video_history', 'opened_video_history_order')`).all();
  if (results.length !== 3) {
    await db.prepare(`CREATE TABLE IF NOT EXISTS history_page_titles (
      page_url TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS opened_video_history (
      id INTEGER PRIMARY KEY,
      source_page TEXT NOT NULL,
      url TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      opened_at TEXT NOT NULL,
      UNIQUE (source_page, url)
    )`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS opened_video_history_order
      ON opened_video_history (opened_at DESC, id DESC)`).run();
  }
  readyDatabases.add(db);
}

export async function rememberPageTitle(db, pageUrl, title, time) {
  await ensureHistoryDetails(db);
  await db.prepare(`INSERT INTO history_page_titles (page_url, title, updated_at) VALUES (?, ?, ?)
    ON CONFLICT (page_url) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at
    WHERE excluded.updated_at >= history_page_titles.updated_at`).bind(pageUrl, title, time).run();
}
