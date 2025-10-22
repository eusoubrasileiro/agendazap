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
    .min(1, "Datetime cannot be empty")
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
    "Início (ISO 8601 format, e.g., 2024-01-15T09:00:00Z or 2024-01-15)"
  ),
  endTime: isoDateTimeString(
    "Término (ISO 8601 format, e.g., 2024-01-15T17:00:00Z or 2024-01-15)"
  ),
});

export const createGoogleCalendarTools = () => {

  // --- Tool: List Events ----
  // Helper to format a Google Calendar event
  function formatEvent(event: calendar_v3.Schema$Event): string {
    const summary = event.summary || "(no title)";
    const start = event.start?.dateTime || event.start?.date || "?";
    const end = event.end?.dateTime || event.end?.date || "?";
    return `- ${summary} (${start} → ${end})`;
  }

  const queryEvents = tool(
    async (input, config) => {
      const userId = config.context?.userId;
      if (!userId) {
        return "Nenhum usuário Google associado ao agente. Conecte a conta antes de consultar o calendário.";
      }

      const calendarId = config.context?.calendarId;
      if (!calendarId) {
        return "Nenhum calendário selecionado. Utilize o cliente para escolher um calendário antes de chamar esta ferramenta.";
      }

      let calendar: calendar_v3.Calendar;
      try {
        calendar = getGoogleCalendarClient(userId);
      } catch (error) {
        logger.error(`Falha ao obter cliente do Google Calendar: ${(error as Error).message}`, {
          error,
          userId,
        });
        return "Não foi possível acessar o Google Calendar. Revise a conexão OAuth.";
      }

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
      name: "calendar_consulta_eventos",
      description: "Lista eventos agendados de startTime até endTime (ISO 8601).",
      schema: listEventsSchema,
    }
  );

    return [queryEvents];
}
