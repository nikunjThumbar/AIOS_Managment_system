-- AlterTable
ALTER TABLE "AiModel" ADD COLUMN "tier" TEXT;

-- CreateTable
CREATE TABLE "Task" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ROUTING',
    "priority" TEXT NOT NULL DEFAULT 'medium',
    "complexity" TEXT NOT NULL DEFAULT 'moderate',
    "modelTier" TEXT,
    "agentId" TEXT,
    "plannedModel" TEXT,
    "answeredBy" TEXT,
    "routedBy" TEXT,
    "routerReason" TEXT,
    "routingMs" INTEGER,
    "result" TEXT,
    "resultMeta" JSONB,
    "error" TEXT,
    "conversationId" TEXT,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Task_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Task_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Task_organizationId_createdAt_idx" ON "Task"("organizationId", "createdAt");
