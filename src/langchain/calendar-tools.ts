import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { type calendar_v3 } from "googleapis";
import { getGoogleCalendarClient } from "@routes/google-oauth";
import { logger } from "logger";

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
    .min(1, "Datetime é obrigatório")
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
const listEventsSchema = z.object({
  startTime: isoDateTimeString( // concise-short is better for tool usage
    "Início (ISO 8601 format, e.g., 2024-01-15T09:00:00)"
  ),
  endTime: isoDateTimeString(
    "Término (ISO 8601 format, e.g., 2024-01-15T17:00:00)"
  ),
});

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
  const verificaDisponibilidade = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;

      const params: calendar_v3.Params$Resource$Events$List = {
        calendarId,
        singleEvents: true,
        orderBy: "startTime",
        maxResults: 10,
      };

      const parsedInput = listEventsSchema.parse(input);
      if (parsedInput.startTime) {
        params.timeMin = parsedInput.startTime;
      }
      if (parsedInput.endTime) {
        params.timeMax = parsedInput.endTime;
      }

      const response = await calendar.events.list(params);
      const events = response.data.items ?? [];
      if (events.length === 0) {
        return "Horário disponível.";
      }
      else {
        return "Horário ocupado.";
      }
    },
    {
      name: "verifica_disponibilidade_agenda",
      description: "Verifica disponibilidade na agenda no horário de startTime até endTime (ISO 8601).",
      schema: listEventsSchema,
    }
  );

  // --- Tool: List Events ----
  const listaAgendamentos = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;

      const params: calendar_v3.Params$Resource$Events$List = {
        calendarId,
        singleEvents: true,
        orderBy: "startTime",
        maxResults: 10,
      };

      const parsedInput = listEventsSchema.parse(input);
      if (parsedInput.startTime) {
        params.timeMin = parsedInput.startTime;
      }
      if (parsedInput.endTime) {
        params.timeMax = parsedInput.endTime;
      }

      const response = await calendar.events.list(params);
      const events = response.data.items ?? [];
      if (events.length === 0) {
        return "Nenhum evento encontrado.";
      }

      const summary = events.map(formatEvent).join("\n");
      return `Encontrado ${events.length} evento(s):\n${summary}`;
    },
    {
      name: "lista_agendamentos",
      description: "Lista serviços agendados de startTime até endTime (ISO 8601).",
      schema: listEventsSchema,
    }
  );

  // --- Tool: Criar Agendamento ----
  const createEventSchema = z.object({    
    startTime: isoDateTimeString(
      "Início (ISO 8601, e.g., 2024-01-15T09:00:00)"
    ),
    endTime: isoDateTimeString(
      "Término (ISO 8601, e.g., 2024-01-15T10:00:00)"
    ),
    customerName: z.string().min(1, "Nome do cliente é obrigatório").describe("Nome do Cliente"),
    summary: z.string().describe("Descrição: Nome do Serviço"),
    description: z.string().optional().describe("Descrição opcional")
  });

  const criaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;

      const parsed = createEventSchema.parse(input);
      const summary = parsed.summary + ` - ${parsed.customerName}`;
      const event: calendar_v3.Schema$Event = {
        summary,
        description: parsed.description,
        start: { dateTime: parsed.startTime },
        end: { dateTime: parsed.endTime },
      };

      const { data } = await calendar.events.insert({ calendarId, requestBody: event });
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
    eventId: z.string().min(1, "eventId é obrigatório"),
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
        "Reagenda um serviço existente pelo seu eventId (obtenha via lista_agendamentos), novos startTime e endTime (ISO).",
      schema: rescheduleEventSchema,
    }
  );

  // --- Tool: Cancelar Agendamento ----
  const cancelEventSchema = z.object({
    eventId: z.string().min(1, "eventId é obrigatório"),
  });

  const cancelaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;

      const parsed = cancelEventSchema.parse(input);
      await calendar.events.delete({ calendarId, eventId: parsed.eventId });
      return `Agendamento ${parsed.eventId} cancelado.`;
    },
    {
      name: "cancela_agendamento",
      description:
        "Cancela um evento existente pelo seu eventId (obtenha via lista_agendamentos).",
      schema: cancelEventSchema,
    }
  );

  return [verificaDisponibilidade, listaAgendamentos, criaAgendamento, reagendaServico, cancelaAgendamento];
}
