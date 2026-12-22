-- AlterTable
ALTER TABLE "ConversationMessage" ADD COLUMN "ratedAt" DATETIME;
ALTER TABLE "ConversationMessage" ADD COLUMN "ratedById" TEXT;
ALTER TABLE "ConversationMessage" ADD COLUMN "rating" INTEGER;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN "monthlyBudgetUsd" REAL;
