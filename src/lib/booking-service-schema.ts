import { z } from "zod";

/**
 * Shared validation for BookableService create/update payloads.
 * Kept in `src/lib` so the single-service route and the bulk import route
 * enforce identical rules.
 */
export const bookingServiceSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    type: z.enum(["ROOM", "POOL", "TABLE_GAME", "ADVENTURE", "OTHER"]),
    bookingModel: z.enum([
      "EXCLUSIVE_RESOURCE",
      "SHARED_CAPACITY",
      "APPOINTMENT",
      "TICKET_SEAT",
      "MULTI_DAY",
      "SCHEDULED_SESSION",
    ]).default("SHARED_CAPACITY"),
    description: z.string().max(1000).optional().nullable(),
    price: z.coerce.number().min(0).default(0),
    imageUrl: z.string().trim().max(2048).optional().nullable().or(z.literal("")).refine(
      (v) => !v || v === "" || v.startsWith("/uploads/menu/") || /^https?:\/\//i.test(v),
      "Image URL must be an HTTP(S) URL or a menu upload path"
    ),
    capacity: z.coerce.number().int().min(1).max(500).default(2),
    venueCount: z.coerce.number().int().min(1).max(100).default(1),
    minQuantity: z.coerce.number().int().min(1).max(500).default(1),
    maxQuantity: z.coerce.number().int().min(1).max(500).default(10),
    minimumAdvanceMinutes: z.coerce.number().int().min(0).max(525600).default(0),
    maximumAdvanceDays: z.coerce.number().int().min(1).max(3650).default(365),
    bookingCutoffMinutes: z.coerce.number().int().min(0).max(1440).default(0),
    bufferMinutes: z.coerce.number().int().min(0).max(1440).default(0),
    allowSeatSelection: z.boolean().default(false),
    seatsJson: z.array(z.string().trim().min(1).max(20)).optional(),
    slotDurationMinutes: z.coerce.number().int().min(30).max(1440).default(60),
    openingMinutes: z.coerce.number().int().min(0).max(1439).default(480),
    closingMinutes: z.coerce.number().int().min(1).max(1440).default(1380),
    isBookable: z.boolean().default(true),
    isActive: z.boolean().default(true),
    sortOrder: z.coerce.number().int().default(0),
  })
  .superRefine((data, ctx) => {
    if (data.openingMinutes >= data.closingMinutes) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Available until must be after Available from",
        path: ["closingMinutes"],
      });
    }
  });
