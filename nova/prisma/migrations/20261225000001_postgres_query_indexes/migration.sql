-- Query-driven PostgreSQL performance indexes.
--
-- JSONB reminder lookups: the notifications feed and jobs tick use the JSONB
-- existence operator (`"dataJson" ? 'reminderAt'`). A partial GIN index keeps
-- pending reminders cheap to find without indexing already-read rows.
CREATE INDEX "Notification_dataJson_reminder_idx"
  ON "Notification" USING GIN ("dataJson")
  WHERE "readAt" IS NULL;

-- Case-insensitive substring search (`contains` + `mode: "insensitive"` maps to
-- ILIKE '%term%' in PostgreSQL). B-tree indexes cannot accelerate leading-wildcard
-- ILIKE; pg_trgm GIN indexes can. pg_trgm is a standard contrib module (verified
-- on PostgreSQL 17; see docs/postgresql-migration.md).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX "Message_content_trgm_idx"
  ON "Message" USING GIN ("content" gin_trgm_ops);

CREATE INDEX "User_username_trgm_idx"
  ON "User" USING GIN ("username" gin_trgm_ops);

CREATE INDEX "User_displayName_trgm_idx"
  ON "User" USING GIN ("displayName" gin_trgm_ops);

CREATE INDEX "User_email_trgm_idx"
  ON "User" USING GIN ("email" gin_trgm_ops);

CREATE INDEX "FileAsset_name_trgm_idx"
  ON "FileAsset" USING GIN ("name" gin_trgm_ops)
  WHERE "deletedAt" IS NULL;
