import { z } from "zod";
import { DateTime } from "luxon";
import { parseIsoDateTimeString, parseDateLikeString } from "./utils";

// Single source of truth for local business timezone
const ZONE = "America/Sao_Paulo";

const isoDateTimeString = (description: string) =>
  z
    .string()
    .min(16, "Datetime é obrigatório")
    .describe(description)
    .transform((val, ctx) => {
      try {
        return parseIsoDateTimeString(val.trim());
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: (error as Error).message,
        });
        return z.NEVER;
      }
    });

const isoDateString = (description: string) =>
  z
    .string()
    .min(8, "Data é obrigatório")
    .describe(description)
    .transform((val, ctx) => {
      try {
        return parseDateLikeString(val.trim());
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: (error as Error).message,
        });
        return z.NEVER;
      }
    });

// OpenAI’s guides (and Azure’s) explicitly say to add clear descriptions.
// including format hints and examples—so the model knows when to use the tool and 
// how to structure each argument. Put examples directly in the param descriptions
export const nextAvailableSlot = z.object({
  dayStart: isoDateString(
    "Início (Data, e.g., 2025-08-15)"
  ),
  dayEnd: isoDateString(
    "Término (Data, e.g., 2025-08-16)"
  ).optional(),
  durationMinutes: z.number().int().positive().describe("Duração do serviço em minutos (ex: 40)"),
});

  // --- Tool: Criar Agendamento ----
export const createEventSchema = z.object({
    startTime: isoDateTimeString(
      "Início (ISO 8601, e.g., 2024-01-15T09:00:00)"      
    ).refine(       
      // check what must be true, the predicate
      // refine is true if date > now, if not! hence message is shown
      (val) => DateTime.fromISO(val, { zone: ZONE }) > DateTime.now().setZone(ZONE), 
      {
      message: 
        "Horário de início deve ser no futuro; agora é " + 
        DateTime.now().setZone(ZONE).toLocaleString(DateTime.DATETIME_SHORT),
      }
    ),
    durationMinutes: z.number().int().positive().describe("Duração em minutos, ex: 60"),
    clientName: z.string().min(3, "Nome do cliente é obrigatório").describe("Nome do Cliente"),
    summary: z.string().min(5, "Descrição do serviço é obrigatória").describe("Nome do Serviço"),
    //description: z.string().optional().describe("Descrição opcional")
});  

// --- Tool: buscaAgendamentosID ----
export const scheduleEventSchema = z
  .object({
    timeStart: isoDateTimeString(
      "Início (ISO 8601, e.g., 2024-01-15T09:00:00)"
    ).refine(
      // check what must be true, the predicate
      (val) => DateTime.fromISO(val, { zone: ZONE }) > DateTime.now().setZone(ZONE),
      {
        message:
          "Horário de início deve ser no futuro; agora é " +
          DateTime.now().setZone(ZONE).toLocaleString(DateTime.DATETIME_SHORT),
      }
    ),
    timeEnd: isoDateTimeString(
      "Término (ISO 8601, e.g., 2024-01-15T17:00:00)"
    ),
  })
  .superRefine((obj, ctx) => {
    const start = DateTime.fromISO(obj.timeStart).setZone(ZONE);
    const end = DateTime.fromISO(obj.timeEnd).setZone(ZONE);
    if (end <= start) { // check what is wrong
      ctx.addIssue({
        path: ["timeEnd"],
        code: z.ZodIssueCode.custom,
        message: "Término deve ser depois do início",
      });
    }
  });


// --- Tool: Reagendar Agendamento ----
export const rescheduleEventSchema = z
  .object({
    ID: z.string().min(26, "ID é obrigatório"),
    startTime: isoDateTimeString(
      "Novo início (ISO 8601, e.g., 2024-01-15T09:30:00)"
    ).refine(
      // check what must be true, the predicate
      (val) => DateTime.fromISO(val, { zone: ZONE }) > DateTime.now().setZone(ZONE),
      {
        message:
          "Horário de início deve ser no futuro; agora é " +
          DateTime.now().setZone(ZONE).toLocaleString(DateTime.DATETIME_SHORT),
      }
    ),
    endTime: isoDateTimeString(
      "Novo término (ISO 8601, e.g., 2024-01-15T10:30:00)"
    ),
  })
  .superRefine((obj, ctx) => {
    const start = DateTime.fromISO(obj.startTime).setZone(ZONE);
    const end = DateTime.fromISO(obj.endTime).setZone(ZONE);
    if (end <= start) { // check what is wrong
      ctx.addIssue({
        path: ["endTime"],
        code: z.ZodIssueCode.custom,
        message: "Término deve ser depois do início",
      });
    }
  });

// --- Tool: Cancelar Agendamento ----
export const cancelEventSchema = z.object({
    ID: z.string().min(26, "ID é obrigatório"),
});
