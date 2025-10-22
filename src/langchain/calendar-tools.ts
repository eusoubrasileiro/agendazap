import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { type calendar_v3 } from "googleapis";
import { getGoogleCalendarClient } from "@routes/google-oauth";
import { logger } from "logger";

const isoDateTimeString = () =>
  z
    .string()
    .datetime()
    .transform((val, ctx) => {
      const parsed = new Date(val);
      if (Number.isNaN(parsed.getTime())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid ISO 8601 string: "${val}"`,
        });
        return z.NEVER;
      }
      return parsed.toISOString();
    });

const listEventsSchema = z.object({
  startTime: isoDateTimeString().optional(),
  endTime: isoDateTimeString().optional(),
  // simplified version --- avoid uncessary complexity (simple|shorter prompt for agent use)
  // maxResults: z.number().int().min(1).max(50).optional(),
  // query: z.string().min(1).optional(),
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
      // if (parsedInput.query) {
      //   params.q = parsedInput.query;
      // }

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
      description: "Lista eventos agendados de startTime até endTime, utilizando datas ISO.",
      schema: listEventsSchema,
    }
  );

    return [queryEvents];
}
