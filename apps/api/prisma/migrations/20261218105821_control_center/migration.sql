-- AlterTable
ALTER TABLE "AgentVersion" ADD COLUMN "maxCostUsd" REAL;
ALTER TABLE "AgentVersion" ADD COLUMN "maxRuntimeSec" INTEGER;
ALTER TABLE "AgentVersion" ADD COLUMN "maxSteps" INTEGER;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN "haltedAt" DATETIME;
ALTER TABLE "Organization" ADD COLUMN "haltedById" TEXT;

-- CreateTable
CREATE TABLE "Approval" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "agentName" TEXT NOT NULL,
    "userId" TEXT,
    "source" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "risk" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "result" JSONB,
    "error" TEXT,
    "note" TEXT,
    "decidedById" TEXT,
    "decidedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Approval_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Approval_organizationId_status_createdAt_idx" ON "Approval"("organizationId", "status", "createdAt");
