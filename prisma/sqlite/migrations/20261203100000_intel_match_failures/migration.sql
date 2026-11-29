-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_IntelMatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "score" INTEGER NOT NULL DEFAULT 0,
    "filteredOut" TEXT,
    "matched" JSONB NOT NULL,
    "gaps" JSONB NOT NULL,
    "breakdown" JSONB,
    "scoredWith" TEXT NOT NULL DEFAULT '',
    "scoredHash" TEXT NOT NULL DEFAULT '',
    "scoredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "listedAt" DATETIME,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "failedAt" DATETIME,
    "failedHash" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "IntelMatch_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "IntelJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_IntelMatch" ("breakdown", "filteredOut", "gaps", "id", "jobId", "listedAt", "matched", "profileId", "score", "scoredAt", "scoredHash", "scoredWith") SELECT "breakdown", "filteredOut", "gaps", "id", "jobId", "listedAt", "matched", "profileId", "score", "scoredAt", "scoredHash", "scoredWith" FROM "IntelMatch";
DROP TABLE "IntelMatch";
ALTER TABLE "new_IntelMatch" RENAME TO "IntelMatch";
CREATE INDEX "IntelMatch_profileId_score_idx" ON "IntelMatch"("profileId", "score");
CREATE UNIQUE INDEX "IntelMatch_jobId_profileId_key" ON "IntelMatch"("jobId", "profileId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

