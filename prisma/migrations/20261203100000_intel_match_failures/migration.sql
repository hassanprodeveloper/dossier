-- AlterTable
ALTER TABLE "IntelMatch" ADD COLUMN     "failedAt" TIMESTAMP(3),
ADD COLUMN     "failedHash" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "failures" INTEGER NOT NULL DEFAULT 0;

