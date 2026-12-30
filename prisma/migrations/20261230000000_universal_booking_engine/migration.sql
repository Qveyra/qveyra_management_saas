CREATE TYPE "BookingModel" AS ENUM (
  'EXCLUSIVE_RESOURCE',
  'SHARED_CAPACITY',
  'APPOINTMENT',
  'TICKET_SEAT',
  'MULTI_DAY',
  'SCHEDULED_SESSION'
);

ALTER TABLE "BookableService"
  ADD COLUMN "bookingModel" "BookingModel" NOT NULL DEFAULT 'SHARED_CAPACITY',
  ADD COLUMN "minQuantity" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "maxQuantity" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN "minimumAdvanceMinutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "maximumAdvanceDays" INTEGER NOT NULL DEFAULT 365,
  ADD COLUMN "bookingCutoffMinutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "bufferMinutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "allowSeatSelection" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "seatsJson" JSONB;

ALTER TYPE "BookingStatus" ADD VALUE IF NOT EXISTS 'IN_PROGRESS';
ALTER TYPE "BookingStatus" ADD VALUE IF NOT EXISTS 'CHECKED_IN';
ALTER TYPE "BookingStatus" ADD VALUE IF NOT EXISTS 'EARLY_CHECKOUT';
ALTER TYPE "BookingStatus" ADD VALUE IF NOT EXISTS 'NO_SHOW';

ALTER TABLE "Booking"
  ADD COLUMN "endDate" TEXT,
  ADD COLUMN "endMinutes" INTEGER,
  ADD COLUMN "selectedResourceId" TEXT,
  ADD COLUMN "seatNumbers" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "idempotencyKey" TEXT,
  ADD COLUMN "checkedInAt" TIMESTAMP(3),
  ADD COLUMN "completedAt" TIMESTAMP(3),
  ADD COLUMN "cancelledAt" TIMESTAMP(3),
  ADD COLUMN "cancelledReason" TEXT,
  ADD COLUMN "cancelledBy" TEXT,
  ADD COLUMN "noShowAt" TIMESTAMP(3),
  ADD COLUMN "earlyCheckoutAt" TIMESTAMP(3),
  ADD COLUMN "earlyCheckoutBy" TEXT;

CREATE TABLE "BookingResource" (
  "id" TEXT NOT NULL,
  "restaurantId" TEXT NOT NULL,
  "serviceId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "capacity" INTEGER NOT NULL DEFAULT 2,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BookingResource_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BookingResource_serviceId_name_key" ON "BookingResource"("serviceId", "name");
CREATE INDEX "BookingResource_restaurantId_serviceId_isActive_idx" ON "BookingResource"("restaurantId", "serviceId", "isActive");
ALTER TABLE "BookingResource" ADD CONSTRAINT "BookingResource_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BookingResource" ADD CONSTRAINT "BookingResource_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "BookableService"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_selectedResourceId_fkey" FOREIGN KEY ("selectedResourceId") REFERENCES "BookingResource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "BookingHold" (
  "id" TEXT NOT NULL,
  "restaurantId" TEXT NOT NULL,
  "serviceId" TEXT NOT NULL,
  "sessionKey" TEXT NOT NULL,
  "bookingDate" TEXT NOT NULL,
  "startMinutes" INTEGER NOT NULL,
  "durationMinutes" INTEGER NOT NULL,
  "quantity" INTEGER NOT NULL DEFAULT 1,
  "selectedResourceId" TEXT,
  "seatNumbers" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BookingHold_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BookingHold_sessionKey_key" ON "BookingHold"("sessionKey");
CREATE INDEX "BookingHold_restaurantId_serviceId_bookingDate_expiresAt_idx" ON "BookingHold"("restaurantId", "serviceId", "bookingDate", "expiresAt");
CREATE INDEX "BookingHold_expiresAt_idx" ON "BookingHold"("expiresAt");
ALTER TABLE "BookingHold" ADD CONSTRAINT "BookingHold_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BookingHold" ADD CONSTRAINT "BookingHold_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "BookableService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "Booking_restaurantId_idempotencyKey_key"
ON "Booking"("restaurantId", "idempotencyKey")
WHERE "idempotencyKey" IS NOT NULL;
