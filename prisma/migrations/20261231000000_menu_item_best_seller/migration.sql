-- Add Best Seller merchandising flag to MenuItem while preserving all existing records.
ALTER TABLE "MenuItem" ADD COLUMN "isBestSeller" BOOLEAN NOT NULL DEFAULT false;
