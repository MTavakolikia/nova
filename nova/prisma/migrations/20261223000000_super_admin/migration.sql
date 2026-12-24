-- Super admin role + moderation workflow

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

ALTER TABLE "User" ADD COLUMN "role" TEXT NOT NULL DEFAULT 'USER';
ALTER TABLE "User" ADD COLUMN "suspendedAt" DATETIME;
ALTER TABLE "User" ADD COLUMN "suspendedReason" TEXT NOT NULL DEFAULT '';

ALTER TABLE "Report" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'OPEN';
ALTER TABLE "Report" ADD COLUMN "resolvedAt" DATETIME;
ALTER TABLE "Report" ADD COLUMN "resolvedById" TEXT;
ALTER TABLE "Report" ADD COLUMN "resolutionNote" TEXT NOT NULL DEFAULT '';

CREATE INDEX "Report_status_createdAt_idx" ON "Report"("status", "createdAt");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
