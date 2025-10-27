import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { type calendar_v3 } from "googleapis";
import { getGoogleCalendarClient } from "@routes/google-oauth";
import { logger } from "logger";
import { Interval, invertToFree, mergeBusy, toDate, ceilToStep } from "./free-slots";
import e from "cors";

const parseIsoDateTimeString = (input: string): string => {
  const parsed = new Date(input.trim());
  if (Number.isNaN(parsed.getTime()))
    throw new Error(`ISO 8601 string Inválida!: "${input}"`);
  return parsed.toISOString();
};

// Parse only the date part and normalise to YYYY-MM-DD without timezone shifts.
const parseDateLikeString = (input: string): string => {
  const parsed = new Date(input.trim());
  if (isNaN(parsed.getTime()))
    throw new Error(`ISO 8601 date string Inválida!: "${input}"`);  
  // Return only the date part in YYYY-MM-DD format not ISO
  return parsed.toString().slice(0, 10);
};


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
const nextAvailableSlot = z.object({
  dayStart: isoDateString(
    "Início (Data ISO 8601, e.g., 2025-08-15)"
  ),
  dayEnd: isoDateString(
    "Término (Data ISO 8601, e.g., 2025-08-16)"
  ).optional(),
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
  // TODO:
  // 1. use ctx to get working hours
  // 2. reject dayStart / dayEnd outside working hours
  // 3. modify dayStart to be max(dayStart, now)
  const proximosHorariosDisponiveis = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;
      const endOfBusinessHours = 18; // 18:00 hrs - TODO get from config
      const startOfBusinessHours = 9; // 09:00 hrs
      const now = new Date(); // current local time
      let { dayStart, dayEnd, durationMinutes } = nextAvailableSlot.parse(input);
      let startTime = new Date(dayStart); // ISO string to Date
      let endTime: Date;
      
      // in case dayEnd is not provided (undefined) + dayStart is today > business hours ended
      if(!dayEnd && 
          startTime.getDate() == now.getDate() && 
          now.getHours() >= endOfBusinessHours){
        return "O expediente já acabou hoje.";
      }
      // Check if **now** is outside of business hours
      // hence move to next day
      if (startTime.getDate() == now.getDate() && 
          now.getHours() >= endOfBusinessHours){
        startTime.setDate(startTime.getDate() + 1);
        startTime.setHours(startOfBusinessHours, 0, 0, 0);                
      }      
      // in case missing dayEnd, set to dayStart
      endTime = dayEnd ? new Date(dayEnd) : new Date(startTime);
      // we have dayEnd
      endTime.setHours(endOfBusinessHours, 0, 0, 0); // end of day

      const step = 10; // alinhamento de horários em multiples de 10 minutos para evitar minutos quebrados      

      // 1) Consulta free/busy
      const fb = await calendar.freebusy.query({
        requestBody: {
          timeMin: startTime.toISOString(),  // RFC3339 com fuso ou Z
          timeMax: endTime.toISOString(),    // RFC3339 com fuso ou Z
          timeZone: "America/Sao_Paulo", // TODO get from config?
          items: [{ id: calendarId }], // in future can search multiple calendars at once
        },
      }); // Docs: devsite "freebusy.query"
      const day: Interval = { start: toDate(dayStart), end: toDate(dayEnd) };
      const raw = fb.data.calendars?.[calendarId]?.busy ?? [];
      const busy: Interval[] = raw.map((b: any) => ({ start: toDate(b.start), end: toDate(b.end) }));
      type BusyWithFlags = Interval & { fromStart?: boolean; toEnd?: boolean; };
      const free = invertToFree(mergeBusy(busy), day) as BusyWithFlags[]; // is sorted from earlier to later
      // cap end of free slots to business hours -
      for (const slot of free) {
        // in case of multiple days search
        if (slot.start.getHours() < startOfBusinessHours) { 
          slot.start.setHours(startOfBusinessHours, 0, 0, 0);
          slot.fromStart = true;
        }
        if (slot.end.getHours() >= endOfBusinessHours) {
          slot.end.setHours(endOfBusinessHours, 0, 0, 0);
          slot.toEnd = true;
        }
      }

      // 2) Greedy "earliest fit"
      const earliest = day.start;
      const needMs = durationMinutes * 60_000;

      const results = [];
      for (const gap of free) {
        let start = new Date(Math.max(gap.start.getTime(), earliest.getTime()));
        start = ceilToStep(start, step); // alinhamento ao passo
        const end = new Date(start.getTime() + needMs);
        // check if fits in gap is already ordered from query above
        if (start >= gap.start && end <= gap.end) {
          results.push({...gap, start: start});   // save available slot for response
        }
      }      

      let response:string = "";
      if (results.length === 0) {
        response = "Sem horários disponíveis no período.";
      } 
      else {
        response = "Próximos horários disponíveis:\n";
        for(let i=0; i<results.length; i++) {
          const slot = results[i];        
          if (slot.fromStart && slot.toEnd){
            response += "Todos os horários do dia estão livres.";
          }else if(slot.toEnd) {
            response += `Livre até o final do expediente, desde às timeStart: ${slot.start.toLocaleTimeString('pt-BR')} `;
          }else {
            response += `timeStart: ${slot.start.toLocaleTimeString('pt-BR')}`;
          }
          response += "\n";
        }
      }
      return response;
    },
    {
      name: "proximos_horarios_disponiveis",
    description:
      "Retorna próximos horários disponíveis desde startDay até endDay.",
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
      description: "Lista serviços agendados com IDs desde timeStart até timeEnd.",
      schema: scheduleEventSchema,
    }
  );

  // --- Tool: Criar Agendamento ----
  const createEventSchema = z.object({    
    startTime: isoDateTimeString(
      "Início (ISO 8601, e.g., 2024-01-15T09:00:00)"
    ),
    durationMinutes: z.number().int().positive().describe("Duração em minutos, ex: 60"),
    customerName: z.string().min(3, "Nome do cliente é obrigatório").describe("Nome do Cliente"),
    summary: z.string().min(5, "Descrição do serviço é obrigatória").describe("Nome do Serviço"),
    //description: z.string().optional().describe("Descrição opcional")
  }).refine(
    (data) => new Date(data.startTime) < new Date(),
    {
      message: "Horário de início deve ser no futuro",
      path: ["startTime"]
    }
  );  

  const criaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;

      const parsed = createEventSchema.parse(input);
      // sum duration to start time
      const endTime = new Date(new Date(parsed.startTime).getTime() + parsed.durationMinutes * 60_000);
      const summary = parsed.summary + ` - ${parsed.customerName}`;
      const endOfBusinessHours = 18; // 18:00 hrs - TODO get from config
      const startOfBusinessHours = 9; // 09:00 hrs
      const endOfDay = new Date().setHours(24, 0, 0, 0);

      // Check if within business hours
      const startDate = new Date(parsed.startTime);
      const endDate = new Date(endTime);
      if (startDate.getHours() < startOfBusinessHours || startDate.getHours() >= endOfBusinessHours) {
        return `Horário de início (${startDate.toLocaleTimeString()}) fora do horário comercial (${startOfBusinessHours}:00 - ${endOfBusinessHours}:00).`;
      }
      if (endDate.getHours() <= startOfBusinessHours || endDate.getHours() > endOfBusinessHours) {
        return `Horário de término (${endDate.toLocaleTimeString()}) fora do horário comercial (${startOfBusinessHours}:00 - ${endOfBusinessHours}:00).`;
      }

      const { data } = await calendar.events.insert(
        { 
          calendarId, 
          requestBody: {
            summary,
            start: { dateTime: parsed.startTime },
            end: { dateTime: endTime.toISOString() },
          }          
        }
      );
      return `Agendamento criado. ID: ${data.id ?? ""}`;
    },
    {
      name: "cria_agendamento",
      description:
        "Cria um novo agendamento com customerName, startTime, durationMinutes.",
      schema: createEventSchema,
    }
  );

  // --- Tool: Reagendar Agendamento ----
  const rescheduleEventSchema = z.object({
    ID: z.string().min(26, "ID é obrigatório"),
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
        eventId: parsed.ID,
        requestBody: {
          start: { dateTime: parsed.startTime },
          end: { dateTime: parsed.endTime },
        },
      });
      return `Agendamento ${parsed.ID} reagendado.`;
    },
    {
      name: "reagenda_servico",
      description:
        "Reagenda um serviço existente pelo seu ID (obtenha via busca_agendamentos_id), novos startTime e endTime.",
      schema: rescheduleEventSchema,
    }
  );

  // --- Tool: Cancelar Agendamento ----
  const cancelEventSchema = z.object({
    ID: z.string().min(26, "ID é obrigatório"),
  });

  const cancelaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveCalendar(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;

      const parsed = cancelEventSchema.parse(input);
      await calendar.events.delete(
        { 
          calendarId, 
          eventId: parsed.ID 
        }
        );
      return `Agendamento ${parsed.ID} cancelado.`;
    },
    {
      name: "cancela_agendamento",
      description:
        "Cancela um agendamento existente pelo seu ID (obtenha via busca_agendamentos_id).",
      schema: cancelEventSchema,
    }
  );

  return [proximosHorariosDisponiveis, criaAgendamento, buscaAgendamentosID, reagendaServico, cancelaAgendamento];
}
