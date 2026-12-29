CREATE TYPE "BookingSource" AS ENUM ('CUSTOMER', 'REMOTE_CUSTOMER', 'ADMIN');
ALTER TYPE "OrderSource" ADD VALUE IF NOT EXISTS 'REMOTE_CUSTOMER';

CREATE TABLE "BusinessCustomer" (
  "id" TEXT NOT NULL,
  "restaurantId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "email" TEXT,
  "address" TEXT,
  "notes" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BusinessCustomer_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Order" ALTER COLUMN "tableSessionId" DROP NOT NULL;
ALTER TABLE "Order" ADD COLUMN "customerId" TEXT;
ALTER TABLE "Order" ADD COLUMN "deliveryAddress" TEXT;
ALTER TABLE "Booking" ADD COLUMN "customerId" TEXT;
ALTER TABLE "Booking" ADD COLUMN "source" "BookingSource" NOT NULL DEFAULT 'CUSTOMER';

CREATE UNIQUE INDEX "BusinessCustomer_restaurantId_phone_key" ON "BusinessCustomer"("restaurantId", "phone");
CREATE INDEX "BusinessCustomer_restaurantId_name_idx" ON "BusinessCustomer"("restaurantId", "name");
CREATE INDEX "BusinessCustomer_restaurantId_isActive_idx" ON "BusinessCustomer"("restaurantId", "isActive");
CREATE INDEX "Order_customerId_createdAt_idx" ON "Order"("customerId", "createdAt");
CREATE INDEX "Booking_customerId_createdAt_idx" ON "Booking"("customerId", "createdAt");
ALTER TABLE "BusinessCustomer" ADD CONSTRAINT "BusinessCustomer_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Order" ADD CONSTRAINT "Order_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "BusinessCustomer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "BusinessCustomer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Order" DROP CONSTRAINT IF EXISTS "Order_tableSessionId_fkey";
ALTER TABLE "Order" ADD CONSTRAINT "Order_tableSessionId_fkey" FOREIGN KEY ("tableSessionId") REFERENCES "TableSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "CustomerVerification" (
    "id" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "codeExpiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "verifiedCustomerId" TEXT,
    "verifiedTokenHash" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "verificationExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomerVerification_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CustomerVerification_restaurantId_phone_createdAt_idx"
ON "CustomerVerification"("restaurantId", "phone", "createdAt");
CREATE INDEX "CustomerVerification_verifiedTokenHash_idx"
ON "CustomerVerification"("verifiedTokenHash");
ALTER TABLE "CustomerVerification"
ADD CONSTRAINT "CustomerVerification_restaurantId_fkey"
FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
