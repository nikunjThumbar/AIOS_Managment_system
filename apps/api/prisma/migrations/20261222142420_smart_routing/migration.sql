-- AlterTable
ALTER TABLE "EvalRun" ADD COLUMN "agentModelId" TEXT;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Organization" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "haltedAt" DATETIME,
    "haltedById" TEXT,
    "monthlyBudgetUsd" REAL,
    "routingMode" TEXT NOT NULL DEFAULT 'balanced',
    "hardBudgetStop" BOOLEAN NOT NULL DEFAULT false
);
INSERT INTO "new_Organization" ("createdAt", "haltedAt", "haltedById", "hardBudgetStop", "id", "monthlyBudgetUsd", "name", "slug") SELECT "createdAt", "haltedAt", "haltedById", "hardBudgetStop", "id", "monthlyBudgetUsd", "name", "slug" FROM "Organization";
DROP TABLE "Organization";
ALTER TABLE "new_Organization" RENAME TO "Organization";
CREATE UNIQUE INDEX "Organization_slug_key" ON "Organization"("slug");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
