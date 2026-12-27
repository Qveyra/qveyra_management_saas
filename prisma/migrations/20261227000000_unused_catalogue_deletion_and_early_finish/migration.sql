-- Allow deleting catalogue items and booking services that are no longer in
-- active use, while preserving historical order lines and bookings via SET NULL
-- plus name snapshots. Also store early-finish discount details on Booking.

-- AlterTable
ALTER TABLE "OrderItem" ALTER COLUMN "menuItemId" DROP NOT NULL;

-- DropForeignKey
ALTER TABLE "OrderItem" DROP CONSTRAINT "OrderItem_menuItemId_fkey";

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_menuItemId_fkey" FOREIGN KEY ("menuItemId") REFERENCES "MenuItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "Booking"
  ADD COLUMN "serviceName" TEXT,
  ADD COLUMN "chargedAmount" DECIMAL(10,2),
  ADD COLUMN "discountAmount" DECIMAL(10,2),
  ADD COLUMN "discountPercent" DECIMAL(5,2),
  ALTER COLUMN "serviceId" DROP NOT NULL;

-- Snapshot the service name on existing bookings before relaxing the FK.
UPDATE "Booking" b
SET "serviceName" = s."name"
FROM "BookableService" s
WHERE b."serviceId" = s."id" AND b."serviceName" IS NULL;

-- DropForeignKey
ALTER TABLE "Booking" DROP CONSTRAINT "Booking_serviceId_fkey";

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "BookableService"("id") ON DELETE SET NULL ON UPDATE CASCADE;
