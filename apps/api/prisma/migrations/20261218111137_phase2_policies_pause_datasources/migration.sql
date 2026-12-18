-- AlterTable
ALTER TABLE "Approval" ADD COLUMN "stepId" TEXT;
ALTER TABLE "Approval" ADD COLUMN "workflowRunId" TEXT;

-- CreateTable
CREATE TABLE "DataSource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "type" TEXT NOT NULL,
    "secretEnc" TEXT,
    "path" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DataSource_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AgentVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "instructions" TEXT NOT NULL,
    "aiModelId" TEXT NOT NULL,
    "temperature" REAL,
    "maxOutputTokens" INTEGER,
    "webSearch" BOOLEAN NOT NULL DEFAULT false,
    "reasoning" TEXT,
    "tools" JSONB,
    "fallbackModelIds" JSONB,
    "maxCostUsd" REAL,
    "maxSteps" INTEGER,
    "maxRuntimeSec" INTEGER,
    "allowedEmailDomains" JSONB,
    "allowedApiHosts" JSONB,
    "approveAllActions" BOOLEAN NOT NULL DEFAULT false,
    "dataSourceIds" JSONB,
    "changeNote" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentVersion_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AgentVersion_aiModelId_fkey" FOREIGN KEY ("aiModelId") REFERENCES "AiModel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_AgentVersion" ("agentId", "aiModelId", "changeNote", "createdAt", "createdById", "fallbackModelIds", "id", "instructions", "maxCostUsd", "maxOutputTokens", "maxRuntimeSec", "maxSteps", "reasoning", "temperature", "tools", "version", "webSearch") SELECT "agentId", "aiModelId", "changeNote", "createdAt", "createdById", "fallbackModelIds", "id", "instructions", "maxCostUsd", "maxOutputTokens", "maxRuntimeSec", "maxSteps", "reasoning", "temperature", "tools", "version", "webSearch" FROM "AgentVersion";
DROP TABLE "AgentVersion";
ALTER TABLE "new_AgentVersion" RENAME TO "AgentVersion";
CREATE UNIQUE INDEX "AgentVersion_agentId_version_key" ON "AgentVersion"("agentId", "version");
CREATE TABLE "new_WorkflowRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "workflowId" TEXT,
    "taskId" TEXT,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "input" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "output" TEXT,
    "error" TEXT,
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "pauseRequested" BOOLEAN NOT NULL DEFAULT false,
    "pausedReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "WorkflowRun_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WorkflowRun_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_WorkflowRun" ("cancelRequested", "createdAt", "error", "finishedAt", "id", "input", "name", "organizationId", "output", "status", "taskId", "userId", "workflowId") SELECT "cancelRequested", "createdAt", "error", "finishedAt", "id", "input", "name", "organizationId", "output", "status", "taskId", "userId", "workflowId" FROM "WorkflowRun";
DROP TABLE "WorkflowRun";
ALTER TABLE "new_WorkflowRun" RENAME TO "WorkflowRun";
CREATE INDEX "WorkflowRun_organizationId_createdAt_idx" ON "WorkflowRun"("organizationId", "createdAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "DataSource_organizationId_name_key" ON "DataSource"("organizationId", "name");
