-- Juror key mode (behind JUROR_KEY_MODE): Examiner 2 can be the juror's own key.
ALTER TABLE "Demo" ADD COLUMN "examiner2" TEXT;

-- CreateTable
CREATE TABLE "JurorDrip" (
    "address" TEXT NOT NULL,
    "ip" TEXT NOT NULL,
    "uqor" BIGINT NOT NULL,
    "txHash" TEXT,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JurorDrip_pkey" PRIMARY KEY ("address")
);

-- CreateIndex
CREATE INDEX "JurorDrip_createdAt_idx" ON "JurorDrip"("createdAt");
