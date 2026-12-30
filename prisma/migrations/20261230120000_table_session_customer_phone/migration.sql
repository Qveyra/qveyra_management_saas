-- Optional contact name and mobile number for walk-in table sessions.
-- Registered customers remain keyed uniquely by (restaurantId, phone) in BusinessCustomer.
ALTER TABLE "TableSession" ADD COLUMN IF NOT EXISTS "customerPhone" TEXT;

-- Remote customer QR orders have no table session, so payments reference the
-- order directly to keep the revenue ledger complete.
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "orderId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Payment_orderId_key" ON "Payment"("orderId");
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
