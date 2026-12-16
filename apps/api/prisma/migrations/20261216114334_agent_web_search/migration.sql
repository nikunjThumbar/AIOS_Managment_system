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
    "changeNote" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentVersion_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AgentVersion_aiModelId_fkey" FOREIGN KEY ("aiModelId") REFERENCES "AiModel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_AgentVersion" ("agentId", "aiModelId", "changeNote", "createdAt", "createdById", "id", "instructions", "maxOutputTokens", "temperature", "version") SELECT "agentId", "aiModelId", "changeNote", "createdAt", "createdById", "id", "instructions", "maxOutputTokens", "temperature", "version" FROM "AgentVersion";
DROP TABLE "AgentVersion";
ALTER TABLE "new_AgentVersion" RENAME TO "AgentVersion";
CREATE UNIQUE INDEX "AgentVersion_agentId_version_key" ON "AgentVersion"("agentId", "version");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
