ALTER TABLE saved_videos ADD COLUMN starred INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0,1));
ALTER TABLE saved_videos ADD COLUMN link_status TEXT;
ALTER TABLE saved_videos ADD COLUMN link_http_status INTEGER;
ALTER TABLE saved_videos ADD COLUMN link_message TEXT;
ALTER TABLE saved_videos ADD COLUMN link_checked_at TEXT;

CREATE TABLE analysis_favorites (
  url TEXT PRIMARY KEY
);
