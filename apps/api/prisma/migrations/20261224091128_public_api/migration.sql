-- AlterTable
ALTER TABLE "ApiToken" ADD COLUMN "allowedAgentIds" JSONB;
ALTER TABLE "ApiToken" ADD COLUMN "webhookSecretEnc" TEXT;

-- CreateTable
CREATE TABLE "ApiRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "output" TEXT,
    "error" TEXT,
    "model" TEXT,
    "costUsd" REAL NOT NULL DEFAULT 0,
    "latencyMs" INTEGER,
    "metadata" JSONB,
    "idempotencyKey" TEXT,
    "callbackUrl" TEXT,
    "callbackStatus" TEXT,
    "callbackAttempts" INTEGER NOT NULL DEFAULT 0,
    "callbackError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "ApiRun_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "ApiRun_organizationId_createdAt_idx" ON "ApiRun"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "ApiRun_tokenId_status_idx" ON "ApiRun"("tokenId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ApiRun_tokenId_idempotencyKey_key" ON "ApiRun"("tokenId", "idempotencyKey");
