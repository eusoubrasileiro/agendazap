import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { type calendar_v3 } from "googleapis";
import { getGoogleCalendarClient } from "@routes/google-oauth";
import { logger } from "logger";
import { Interval, invertToFree, mergeBusy, toDate, ceilToStep } from "./free-slots";

const parseIsoLikeString = (input: string): string => {
  // native Date understands many formats, but requires timezone if no trailing "Z".
  // If the string lacks timezone information, assume Brazil time (UTC-03:00) and normalise to UTC.
  const hasTimezone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(input);
  const candidate = hasTimezone ? input : `${input}-03:00`;

  const parsed = new Date(candidate);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid ISO 8601 string: "${input}"`);
  }
  return parsed.toISOString();
};

const isoDateTimeString = (description: string) =>
  z
    .string()
    .min(16, "Datetime é obrigatório")
    .describe(description)
    .transform((val, ctx) => {
      try {
        return parseIsoLikeString(val.trim());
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
const nextAvailableSlot = z.object({
  dayStart: isoDateTimeString( // concise-short is better for tool usage
    "Início (ISO 8601 format, e.g., 2024-01-15T09:00:00)"
  ),
  dayEnd: isoDateTimeString(
    "Término (ISO 8601 format, e.g., 2024-01-15T17:00:00)"
  ),
  durationMinutes: z.number().int().positive().describe("Duração do serviço em minutos (ex: 40)"),
});

const scheduleEventSchema = z.object({
  timeStart: isoDateTimeString( // concise-short is better for tool usage
    "Início (ISO 8601 format, e.g., 2024-01-15T09:00:00)"
  ),
  timeEnd: isoDateTimeString(
    "Término (ISO 8601 format, e.g., 2024-01-15T17:00:00)"
  )}
);

export const createGoogleCalendarTools = () => {

  // --- Tool: List Events ----
  // Helper to format a Google Calendar event (without timezone suffixes)
  const compactDateTime = (s?: string | null): string => {
    if (!s) return "?";
    // Keep date-only values (YYYY-MM-DD) as-is
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    // Extract YYYY-MM-DD and HH:MM:SS, drop fractional seconds and timezone
    const m = s.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/);
    if (m) return `${m[1]}T${m[2]}`;
    return s; // fallback when format is unexpected
  };

  function formatEvent(event: calendar_v3.Schema$Event): string {
    const summary = event.summary || "(no title)";
    const start = compactDateTime(event.start?.dateTime || event.start?.date);
    const end = compactDateTime(event.end?.dateTime || event.end?.date);
    return `- ${summary} - ID - ${event.id} - (${start} → ${end})`;
  }

  // DRY helper to resolve Google Calendar client + selected calendar
  function resolveCalendar(config: any):
    | { calendar: calendar_v3.Calendar; calendarId: string }
    | { error: string } {
    const userId = config.context?.userId as string | undefined;
    if (!userId) {
      return { error: "Nenhum usuário Google associado ao agente. Conecte a conta antes de prosseguir." };
    }
    const calendarId = config.context?.calendarId as string | undefined;
    if (!calendarId) {
      return { error: "Nenhum calendário selecionado. Utilize o cliente para escolher um calendário." };
    }
    try {
      const calendar = getGoogleCalendarClient(userId);
      return { calendar, calendarId };
    } catch (error) {
      logger.error(`Falha ao obter cliente do Google Calendar: ${(error as Error).message}`, {
        error,
        userId,
      });
      return { error: "Não foi possível acessar o Google Calendar. Revise a conexão OAuth." };
    }
  }

  // --- Tool: Check Availability ----
  const encontraHorarioDisponivel = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;
      const { dayStart, dayEnd, durationMinutes } = nextAvailableSlot.parse(input);

      const step = 10; // alinhamento de horários em multiples de 10 minutos para evitar minutos quebrados
      const day: Interval = { start: toDate(dayStart), end: toDate(dayEnd) };

      // 1) Consulta free/busy
      const fb = await calendar.freebusy.query({
        requestBody: {
          timeMin: day.start.toISOString(),  // RFC3339 com fuso ou Z
          timeMax: day.end.toISOString(),
          items: [{ id: calendarId }], // in future can search multiple calendars at once
        },
      }); // Docs: devsite "freebusy.query"
      const raw = fb.data.calendars?.[calendarId]?.busy ?? [];
      const busy: Interval[] = raw.map((b: any) => ({ start: toDate(b.start), end: toDate(b.end) }));
      const free = invertToFree(mergeBusy(busy), day);

      // 2) Greedy "earliest fit"
      const earliest = day.start;
      const needMs = durationMinutes * 60_000;

      for (const gap of free) {
        let start = new Date(Math.max(gap.start.getTime(), earliest.getTime()));
        start = ceilToStep(start, step); // alinhamento ao passo
        const end = new Date(start.getTime() + needMs);
        if (start >= gap.start && end <= gap.end) {
          return `Disponível: ${start.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })} → ${end.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}`;
        }
      }
      return "Sem disponibilidade nesse período.";
    },
    {
      name: "encontra_horario_disponivel",
    description:
      "Busca e retorna o próximo horário disponível na agenda desde startDay até endDay (ISO 8601).",
    schema: nextAvailableSlot,
    }
  );

  // --- Tool: List Events ----
  const buscaAgendamentosID = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;

      const response = await calendar.events.list(
        {
          calendarId,
          singleEvents: true,
          orderBy: "startTime",
          maxResults: 10,
          timeMin: input.timeStart,
          timeMax: input.timeEnd,
        }
      );
      const events = response.data.items ?? [];
      if (events.length === 0)
        return "Nenhum evento encontrado.";

      const summary = events.map(formatEvent).join("\n");
      return `Encontrado ${events.length} evento(s):\n${summary}`;
    },
    {
      name: "busca_agendamentos_id",
      description: "Lista serviços agendados e IDs desde timeStart até timeEnd (ISO 8601).",
      schema: scheduleEventSchema,
    }
  );

  // --- Tool: Criar Agendamento ----
  const createEventSchema = z.object({    
    startTime: isoDateTimeString(
      "Início (ISO 8601, e.g., 2024-01-15T09:00:00)"
    ),
    // TODO:
    // Its better to have a duration instead of endTime!!!
    endTime: isoDateTimeString(
      "Término (ISO 8601, e.g., 2024-01-15T10:00:00)"
    ),
    customerName: z.string().min(3, "Nome do cliente é obrigatório").describe("Nome do Cliente"),
    summary: z.string().min(5, "Descrição do serviço é obrigatória").describe("Nome do Serviço"),
    //description: z.string().optional().describe("Descrição opcional")
  }).refine(
    (data) => new Date(data.startTime) > new Date(),
    {
      message: "Horário de início deve ser no futuro",
      path: ["startTime"]
    }
  ).refine(
    (data) => new Date(data.endTime) > new Date(data.startTime),
    {
      message: "Horário de término deve ser após o horário de início",
      path: ["endTime"]
    }
  );

  const criaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;

      const parsed = createEventSchema.parse(input);
      const summary = parsed.summary + ` - ${parsed.customerName}`;
      const { data } = await calendar.events.insert(
        { 
          calendarId, 
          requestBody: {
            summary,
            start: { dateTime: parsed.startTime },
            end: { dateTime: parsed.endTime },
          }          
        }
      );
      return `Agendamento criado. ID: ${data.id ?? "(desconhecido)"}`;
    },
    {
      name: "cria_agendamento",
      description:
        "Cria um novo agendamento. Requer customerName, startTime e endTime (ISO).",
      schema: createEventSchema,
    }
  );

  // --- Tool: Reagendar Agendamento ----
  const rescheduleEventSchema = z.object({
    eventId: z.string().min(26, "eventId é obrigatório"),
    startTime: isoDateTimeString(
      "Novo início (ISO 8601, e.g., 2024-01-15T09:30:00)"
    ),
    endTime: isoDateTimeString(
      "Novo término (ISO 8601, e.g., 2024-01-15T10:30:00)"
    ),
  });

  const reagendaServico = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;

      const parsed = rescheduleEventSchema.parse(input);
      await calendar.events.update({
        calendarId,
        eventId: parsed.eventId,
        requestBody: {
          start: { dateTime: parsed.startTime },
          end: { dateTime: parsed.endTime },
        },
      });
      return `Agendamento ${parsed.eventId} reagendado.`;
    },
    {
      name: "reagenda_servico",
      description:
        "Reagenda um serviço existente pelo seu eventId (obtenha via busca_eventos_id), novos startTime e endTime (ISO).",
      schema: rescheduleEventSchema,
    }
  );

  // --- Tool: Cancelar Agendamento ----
  const cancelEventSchema = z.object({
    eventId: z.string().min(26, "eventId é obrigatório"),
  });

  const cancelaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;

      const parsed = cancelEventSchema.parse(input);
      await calendar.events.delete(
        { calendarId, 
          eventId: parsed.eventId 
        }
        );
      return `Agendamento ${parsed.eventId} cancelado.`;
    },
    {
      name: "cancela_agendamento",
      description:
        "Cancela um evento existente pelo seu eventId (obtenha via busca_eventos_id).",
      schema: cancelEventSchema,
    }
  );

  return [encontraHorarioDisponivel, criaAgendamento, buscaAgendamentosID, reagendaServico, cancelaAgendamento];
}
