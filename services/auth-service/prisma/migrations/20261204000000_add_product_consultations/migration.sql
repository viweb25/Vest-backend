-- CreateEnum
CREATE TYPE "ConsultationStatus" AS ENUM ('NEW', 'CONTACTED', 'SCHEDULED', 'CLOSED');

-- CreateTable
CREATE TABLE "product_consultations" (
    "id" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "userId" TEXT,
    "productId" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "productType" TEXT,
    "productCategory" TEXT,
    "productDescription" TEXT,
    "name" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phoneCountryCode" TEXT NOT NULL DEFAULT '+91',
    "phone" TEXT NOT NULL,
    "designation" TEXT,
    "location" TEXT,
    "requirements" TEXT,
    "status" "ConsultationStatus" NOT NULL DEFAULT 'NEW',
    "emailSent" BOOLEAN NOT NULL DEFAULT false,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_consultations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "product_consultations_referenceId_key" ON "product_consultations"("referenceId");

-- CreateIndex
CREATE INDEX "product_consultations_userId_idx" ON "product_consultations"("userId");

-- CreateIndex
CREATE INDEX "product_consultations_email_idx" ON "product_consultations"("email");

-- CreateIndex
CREATE INDEX "product_consultations_productId_idx" ON "product_consultations"("productId");

-- CreateIndex
CREATE INDEX "product_consultations_createdAt_idx" ON "product_consultations"("createdAt");

-- AddForeignKey
ALTER TABLE "product_consultations" ADD CONSTRAINT "product_consultations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
