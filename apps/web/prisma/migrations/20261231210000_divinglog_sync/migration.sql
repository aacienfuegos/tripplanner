-- CreateEnum
CREATE TYPE "DiveImportKind" AS ENUM ('DIVE', 'SITE', 'CERTIFICATION', 'TRIP');

-- CreateEnum
CREATE TYPE "DiveImportStatus" AS ENUM ('PENDING', 'DISCARDED');

-- AlterEnum
ALTER TYPE "OAuthClientKind" ADD VALUE 'DEVICE';

-- CreateTable
CREATE TABLE "OAuthDeviceCode" (
    "deviceCodeHash" TEXT NOT NULL,
    "userCodeHash" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "scopes" TEXT[],
    "intervalSeconds" INTEGER NOT NULL,
    "lastPolledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT,
    "csrfTokenHash" TEXT,
    "grantId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "deniedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "OAuthDeviceCode_pkey" PRIMARY KEY ("deviceCodeHash")
);

-- CreateTable
CREATE TABLE "DiveImportItem" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "DiveImportKind" NOT NULL,
    "externalId" TEXT NOT NULL,
    "status" "DiveImportStatus" NOT NULL DEFAULT 'PENDING',
    "payload" JSONB,
    "samples" INTEGER NOT NULL DEFAULT 0,
    "targetId" TEXT,
    "diveExternalIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DiveImportItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OAuthDeviceCode_userCodeHash_key" ON "OAuthDeviceCode"("userCodeHash");

-- CreateIndex
CREATE INDEX "OAuthDeviceCode_clientId_idx" ON "OAuthDeviceCode"("clientId");

-- CreateIndex
CREATE INDEX "OAuthDeviceCode_userId_idx" ON "OAuthDeviceCode"("userId");

-- CreateIndex
CREATE INDEX "OAuthDeviceCode_grantId_idx" ON "OAuthDeviceCode"("grantId");

-- CreateIndex
CREATE INDEX "OAuthDeviceCode_expiresAt_idx" ON "OAuthDeviceCode"("expiresAt");

-- CreateIndex
CREATE INDEX "DiveImportItem_userId_status_createdAt_idx" ON "DiveImportItem"("userId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DiveImportItem_userId_kind_externalId_key" ON "DiveImportItem"("userId", "kind", "externalId");

-- AddForeignKey
ALTER TABLE "OAuthDeviceCode" ADD CONSTRAINT "OAuthDeviceCode_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "OAuthClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OAuthDeviceCode" ADD CONSTRAINT "OAuthDeviceCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OAuthDeviceCode" ADD CONSTRAINT "OAuthDeviceCode_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "AgentGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiveImportItem" ADD CONSTRAINT "DiveImportItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

