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
  service: z
    .string()
    .min(1, "Nome do serviço é obrigatório")
    .describe("Nome do serviço exatamente como listado"),
});

  // --- Tool: Criar Agendamento ----
export const createEventSchema = z.object({
    startTime: isoDateTimeString(
      "Início (ISO 8601, e.g., 2024-01-15T09:00:00)"
    ).refine(
      (val) => val.toSeconds() > DateTime.now().setZone(ZONE).toSeconds(),
      {
      message: 
        "Horário de início deve ser no futuro; agora é " + 
        DateTime.now().setZone(ZONE).toLocaleString(DateTime.DATETIME_SHORT),
      }
    ),
    service: z.string().min(1, "Nome do serviço é obrigatório").describe("Nome do serviço exatamente como listado (ex.: Corte Feminino) — a duração será calculada automaticamente"),
    clientName: z.string().min(3, "Nome do cliente é obrigatório").describe("Nome do Cliente"),
    // summary removido do input; será montado como: "<service> - <clientName>"
});  

// --- Tool: buscaAgendamentosID ----
export const scheduleEventSchema = z
  .object({
    timeStart: isoDateTimeString(
      "Início (ISO 8601, e.g., 2024-01-15T09:00:00)"
    ).refine(
      (val) => val.toSeconds() > DateTime.now().setZone(ZONE).toSeconds(),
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
    const start = obj.timeStart;
    const end = obj.timeEnd;
    if (end <= start) { // check what is wrong
      ctx.addIssue({
        path: ["timeEnd"],
        code: z.ZodIssueCode.custom,
        message: "Término deve ser depois do início",
      });
    }
  });


// --- Tool: Reagendar Agendamento ----
export const rescheduleEventSchema = z.object({
  ID: z.string().min(26, "ID é obrigatório"),
  startTime: isoDateTimeString(
    "Novo início (ISO 8601, e.g., 2024-01-15T09:30:00)"
  ).refine(
    (val) => val.toSeconds() > DateTime.now().setZone(ZONE).toSeconds(),
    {
      message:
        "Horário de início deve ser no futuro; agora é " +
        DateTime.now().setZone(ZONE).toLocaleString(DateTime.DATETIME_SHORT),
    }
  ),
  service: z
    .string()
    .min(1, "Nome do serviço é obrigatório")
    .describe("Nome do serviço exatamente como listado"),
});

// --- Tool: Cancelar Agendamento ----
export const cancelEventSchema = z.object({
    ID: z.string().min(26, "ID é obrigatório"),
});
