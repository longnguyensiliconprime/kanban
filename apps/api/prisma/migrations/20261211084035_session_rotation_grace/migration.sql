-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "prevTokenHash" TEXT,
ADD COLUMN     "rotatedAt" TIMESTAMP(3);
