import { z } from "zod";

// ---------- Zod Schemas ----------

const timeRegex = /^\d{2}:\d{2}$/; // HH:MM

export const BusinessTypeSchema = z.enum(["salão", "barbearia", "quadra"]);

export const ServiceSchema = z.object({
  id: z.string().trim().optional(),
  name: z.string().trim().min(1, "service name is required"),
  duration: z.coerce.number().positive("service duration must be > 0"),
  price: z.coerce.number().optional(),
  active: z.boolean().default(true),
});

export const LaunchBreakSchema = z.object({
  start: z.string().regex(timeRegex, "launchBreak.start must be HH:MM"),
  end: z.string().regex(timeRegex, "launchBreak.end must be HH:MM"),
});

export const BusinessHoursSchema = z.object({
  start: z.string().regex(timeRegex, "businessHours.start must be HH:MM").default("09:00"),
  end: z.string().regex(timeRegex, "businessHours.end must be HH:MM").default("18:00"),
  days: z.array(z.string().trim()).nonempty().default(["segunda", "terça", "quarta", "quinta", "sexta"]),
  launchBreak: LaunchBreakSchema.optional(),
});

export const BusinessSchema = z.object({
  id: z.string().trim().optional(),
  name: z.string().trim().min(1, "business.name is required"),
  businessType: BusinessTypeSchema,
  businessHours: BusinessHoursSchema,
  services: z.array(ServiceSchema).min(1, "business.services must contain at least one service"),
  // Booking rules controlling grid alignment and constraints
  booking: z.object({
    // Grid size for start times (minutes). Example: 15 → 09:00, 09:15, 09:30...
    slotSizeMinutes: z.coerce.number().int().positive().default(15),
    // Minimum advance time from now before a booking can start (minutes)
    minNoticeMinutes: z.coerce.number().int().positive().default(60),
    // Maximum days in advance a booking can be created
    maxAdvanceDays: z.coerce.number().int().positive().default(30),
    // Single buffer applied both before and after events (minutes)
    bufferMinutes: z.coerce.number().int().nonnegative().default(0),
  }),
  integrations: z.object({
    googleCalendar: z.object({
      connected: z.boolean().default(false),
      calendarId: z.string().trim().optional(),
      calendarName: z.string().trim().optional(),
    }).default({ connected: false }),
  }).default({ googleCalendar: { connected: false } }),
});

// ---------- Inferred Types ----------

export type businessType = z.infer<typeof BusinessTypeSchema>;
export type Service = z.infer<typeof ServiceSchema>;
export type BusinessHours = z.infer<typeof BusinessHoursSchema>;
export type Business = z.infer<typeof BusinessSchema>;

// Helper that uses zod to validate+default, then assigns IDs that depend on thread context
export const createNormalizedBusiness = (
  input: unknown,
  threadId: string,
): Business => {
  const parsed = BusinessSchema.parse(input) as Business;
  const withIds: Business = {
    ...parsed,
    id: parsed.id && parsed.id.trim() ? parsed.id.trim() : threadId,
    services: parsed.services.map((s, idx) => ({
      ...s,
      id: s.id && s.id.trim() ? s.id.trim() : `${threadId}-svc-${idx}`,
      active: s.active ?? true,
    })),
  };
  return withIds;
};

export const defaultBusinessHours = (): BusinessHours => ({
  start: "09:00",
  end: "18:00",
  days: ["segunda", "terça", "quarta", "quinta", "sexta"],
  // no launchBreak by default
  // launchBreak: { start: "12:00", end: "13:00" },
});

export const defaultBookingRules = (): Business["booking"] =>
  BusinessSchema.shape.booking.parse({});


// MVP-safe presets (used by CLI to create sample agents)
export const businessTypePresets = {
  salon: { // salão
    businessType: "salão" as const,    
    name: "Espaço Elegance",
    icon: "💇‍♀️",
    services: [
      { name: "Corte Feminino", duration: 60, price: 80 },
      { name: "Escova", duration: 45, price: 60 },
      { name: "Coloração", duration: 120, price: 150 },
      { name: "Manicure", duration: 45, price: 40 },
    ],
  },
} as const;

// Shared defaults for CLI/UI
export const defaultBusinessType: businessType = "salão";
export const defaultServiceDuration = 60;
