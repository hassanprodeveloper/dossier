-- CreateTable
CREATE TABLE "IntelSite" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "url" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'learning',
    "recipe" JSONB,
    "fetchWith" TEXT NOT NULL DEFAULT 'http',
    "notes" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "learnedAt" DATETIME,
    "lastRunAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "IntelRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "timings" JSONB NOT NULL,
    "llmCalls" INTEGER NOT NULL DEFAULT 0,
    "tokens" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME
);

-- CreateTable
CREATE TABLE "IntelRunSource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "fetched" INTEGER NOT NULL DEFAULT 0,
    "created" INTEGER NOT NULL DEFAULT 0,
    "duplicate" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "IntelRunSource_runId_fkey" FOREIGN KEY ("runId") REFERENCES "IntelRun" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "IntelJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL,
    "titleKey" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "companyKey" TEXT NOT NULL,
    "place" TEXT NOT NULL DEFAULT '',
    "placeKey" TEXT NOT NULL DEFAULT '',
    "remote" BOOLEAN,
    "employmentType" TEXT NOT NULL DEFAULT 'unknown',
    "description" TEXT NOT NULL DEFAULT '',
    "contentHash" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'open',
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" DATETIME
);

-- CreateTable
CREATE TABLE "IntelJobPosting" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "siteId" TEXT,
    "postingId" TEXT,
    "url" TEXT NOT NULL DEFAULT '',
    "via" TEXT NOT NULL DEFAULT '',
    "title" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "place" TEXT NOT NULL DEFAULT '',
    "remote" BOOLEAN,
    "salary" TEXT NOT NULL DEFAULT '',
    "employmentType" TEXT NOT NULL DEFAULT 'unknown',
    "postedAt" DATETIME,
    "description" TEXT NOT NULL DEFAULT '',
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IntelJobPosting_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "IntelJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "IntelJobPosting_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "IntelSite" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "IntelMatch" (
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
    CONSTRAINT "IntelMatch_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "IntelJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "IntelCompany" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "domain" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "profile" JSONB,
    "error" TEXT,
    "researchedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "IntelSkillSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "skill" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "week" DATETIME NOT NULL,
    "scope" TEXT NOT NULL,
    "jobCount" INTEGER NOT NULL,
    "weightedScore" REAL NOT NULL
);

-- CreateTable
CREATE TABLE "IntelLearningPath" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "profileId" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "basedOn" JSONB NOT NULL,
    "generatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "IntelLlmCall" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT,
    "task" TEXT NOT NULL,
    "backend" TEXT NOT NULL,
    "model" TEXT NOT NULL DEFAULT '',
    "durationMs" INTEGER NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "ok" BOOLEAN NOT NULL,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "IntelSourceBudget" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "IntelSite_url_key" ON "IntelSite"("url");

-- CreateIndex
CREATE INDEX "IntelRun_startedAt_idx" ON "IntelRun"("startedAt");

-- CreateIndex
CREATE INDEX "IntelRunSource_runId_idx" ON "IntelRunSource"("runId");

-- CreateIndex
CREATE INDEX "IntelJob_status_lastSeenAt_idx" ON "IntelJob"("status", "lastSeenAt");

-- CreateIndex
CREATE INDEX "IntelJob_companyKey_idx" ON "IntelJob"("companyKey");

-- CreateIndex
CREATE INDEX "IntelJobPosting_jobId_idx" ON "IntelJobPosting"("jobId");

-- CreateIndex
CREATE INDEX "IntelJobPosting_postingId_idx" ON "IntelJobPosting"("postingId");

-- CreateIndex
CREATE UNIQUE INDEX "IntelJobPosting_source_externalId_key" ON "IntelJobPosting"("source", "externalId");

-- CreateIndex
CREATE INDEX "IntelMatch_profileId_score_idx" ON "IntelMatch"("profileId", "score");

-- CreateIndex
CREATE UNIQUE INDEX "IntelMatch_jobId_profileId_key" ON "IntelMatch"("jobId", "profileId");

-- CreateIndex
CREATE UNIQUE INDEX "IntelCompany_key_key" ON "IntelCompany"("key");

-- CreateIndex
CREATE INDEX "IntelSkillSnapshot_week_scope_idx" ON "IntelSkillSnapshot"("week", "scope");

-- CreateIndex
CREATE UNIQUE INDEX "IntelSkillSnapshot_skill_week_scope_key" ON "IntelSkillSnapshot"("skill", "week", "scope");

-- CreateIndex
CREATE INDEX "IntelLearningPath_profileId_generatedAt_idx" ON "IntelLearningPath"("profileId", "generatedAt");

-- CreateIndex
CREATE INDEX "IntelLlmCall_runId_idx" ON "IntelLlmCall"("runId");

-- CreateIndex
CREATE INDEX "IntelLlmCall_createdAt_idx" ON "IntelLlmCall"("createdAt");

-- CreateIndex
CREATE INDEX "IntelSourceBudget_source_at_idx" ON "IntelSourceBudget"("source", "at");

