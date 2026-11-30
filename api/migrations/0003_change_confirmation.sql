-- FILE: api/migrations/0003_change_confirmation.sql
-- Change confirmation: each page keeps its confirmed version (baseline) and, while a new version is awaiting a second
-- sighting, a pending version. A change is recorded only when the pending version is seen again.

ALTER TABLE monitored_pages ADD COLUMN baseline_snapshot_id INTEGER REFERENCES snapshots (id) ON DELETE SET NULL;
ALTER TABLE monitored_pages ADD COLUMN pending_snapshot_id INTEGER REFERENCES snapshots (id) ON DELETE SET NULL;

-- Pages that already have snapshots treat their newest one as the confirmed version.
UPDATE monitored_pages
SET baseline_snapshot_id = (SELECT MAX(id) FROM snapshots WHERE snapshots.monitored_page_id = monitored_pages.id);

-- Deleting a snapshot looks up the pages that point at it.
CREATE INDEX idx_monitored_pages_baseline ON monitored_pages (baseline_snapshot_id);
CREATE INDEX idx_monitored_pages_pending ON monitored_pages (pending_snapshot_id);