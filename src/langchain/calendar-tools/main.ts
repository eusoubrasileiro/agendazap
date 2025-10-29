import { tool } from "@langchain/core/tools";
import { DateTime } from "luxon";
import { Interval, invertToFree, mergeBusy, toDate, ceilToStep } from "./free-slots";
import { scheduleEventSchema, nextAvailableSlot, createEventSchema, rescheduleEventSchema, cancelEventSchema } from "./schemas";
import { resolveToolContext, startOfDay, setBusinessStart, setBusinessEnd, formatEvent, ZONE, assertEventOwnership } from "./utils";
export { registerAgentConfigResolver } from "./utils";

export const createGoogleCalendarTools = () => {

  // --- Tool: Check Availability ----
  const proximosHorariosDisponiveis = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId, startOfBusinessHours, endOfBusinessHours } = ctx;
      const now = DateTime.now().setZone(ZONE);
      let { dayStart, dayEnd, durationMinutes } = nextAvailableSlot.parse(input);

      // Local day boundaries in the business timezone
      let startDT = startOfDay(dayStart);

      // Today after hours: early exit when dayEnd is not provided
      if (!dayEnd && now.hasSame(startDT, "day") && now.hour >= endOfBusinessHours) {
        return "O expediente já acabou hoje.";
      }

      // If user asked for today but we're past business hours, move to next day at business start
      if (now.hasSame(startDT, "day") && now.hour >= endOfBusinessHours) {
        startDT = setBusinessStart(startDT.plus({ days: 1 }), startOfBusinessHours);
      }

      // Compute the end boundary
      const endDT = dayEnd
        ? setBusinessEnd(startOfDay(dayEnd), endOfBusinessHours)
        : setBusinessEnd(startDT, endOfBusinessHours);

      const step = 10; // alinhamento de horários em multiples de 10 minutos para evitar minutos quebrados      

      // 1) Consulta free/busy
      const fb = await calendar.freebusy.query({
        requestBody: {
          timeMin: startDT.toUTC().toISO(),
          timeMax: endDT.toUTC().toISO(),
          timeZone: ZONE,
          items: [{ id: calendarId }], // in future can search multiple calendars at once
        },
      }); // Docs: devsite "freebusy.query"
      // Use the computed local boundaries for the inversion window
      const day: Interval = { start: startDT.toJSDate(), end: endDT.toJSDate() };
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
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;
      const parsed = scheduleEventSchema.parse(input);
      // Compute time range in the business timezone
      const startDT = parsed.timeStart;
      const endDT = parsed.timeEnd;
      const response = await calendar.events.list(
        {
          calendarId,
          singleEvents: true,
          orderBy: "startTime",
          maxResults: 10,
          timeMin: startDT.toUTC().toISO(),
          timeMax: endDT.toUTC().toISO(),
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

  const criaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId, costumerId, startOfBusinessHours, endOfBusinessHours } = ctx;

      const parsed = createEventSchema.parse(input);
      const summary = parsed.summary + ` - ${parsed.clientName}`;
      // Compute time range in the business timezone
      const startDT = parsed.startTime;
      const endDT = startDT.plus({ minutes: parsed.durationMinutes });

      // Check if within business hours (in local business timezone)
      if (startDT.hour < startOfBusinessHours || startDT.hour >= endOfBusinessHours) {
        return `Horário de início (${startDT.toFormat('HH:mm')}) fora do horário comercial (${startOfBusinessHours}:00 - ${endOfBusinessHours}:00).`;
      }
      if (endDT.hour < startOfBusinessHours || endDT.hour > endOfBusinessHours || (endDT.hour === endOfBusinessHours && endDT.minute > 0)) {
        return `Horário de término (${endDT.toFormat('HH:mm')}) fora do horário comercial (${startOfBusinessHours}:00 - ${endOfBusinessHours}:00).`;
      }

      const { data } = await calendar.events.insert(
        { 
          calendarId, 
          requestBody: {
            summary,
            // Provide UTC instants for absolute scheduling
            start: { dateTime: startDT.toUTC().toISO() },
            end: { dateTime: endDT.toUTC().toISO() },
            extendedProperties: { private: { costumer_id: costumerId } },
          }          
        }
      );
      return `Agendamento criado. ID: ${data.id ?? ""}`;
    },
    {
      name: "cria_agendamento",
      description:
        "Cria um novo agendamento com clientName, startTime, durationMinutes.",
      schema: createEventSchema,
    }
  );


  const reAgendar = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId, costumerId, startOfBusinessHours, endOfBusinessHours } = ctx;

      const parsed = rescheduleEventSchema.parse(input);
      // Compute time range in the business timezone
      const startDT = parsed.startTime;
      const endDT = parsed.endTime;

      // Check if within business hours
      if (startDT.hour < startOfBusinessHours || startDT.hour >= endOfBusinessHours) {
        return `Horário de início (${startDT.toFormat('HH:mm')}) fora do horário comercial (${startOfBusinessHours}:00 - ${endOfBusinessHours}:00).`;
      }
      if (endDT.hour < startOfBusinessHours || endDT.hour > endOfBusinessHours || (endDT.hour === endOfBusinessHours && endDT.minute > 0)) {
        return `Horário de término (${endDT.toFormat('HH:mm')}) fora do horário comercial (${startOfBusinessHours}:00 - ${endOfBusinessHours}:00).`;
      }
      // Permission check: verify event ownership matches current costumer
      const ok = await assertEventOwnership(calendar, calendarId, parsed.ID, costumerId);
      if (ok !== true) return ok;
      // Use patch to avoid overwriting metadata
      await calendar.events.patch({
        calendarId,
        eventId: parsed.ID,
        requestBody: {
          start: { dateTime: startDT.toUTC().toISO() },
          end: { dateTime: endDT.toUTC().toISO() },
        },
      });
      return `Agendamento ${parsed.ID} reagendado.`;
    },
    {
      name: "reagendar",
      description:
        "Reagenda um serviço existente pelo seu ID (obtenha via busca_agendamentos_id), novos startTime e endTime.",
      schema: rescheduleEventSchema,
    }
  );


  const cancelaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId, costumerId } = ctx;

      const parsed = cancelEventSchema.parse(input);
      // Permission check: verify event ownership matches current costumer
      {
        const ok = await assertEventOwnership(calendar, calendarId, parsed.ID, costumerId);
        if (ok !== true) return ok;
      }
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

  return [proximosHorariosDisponiveis, criaAgendamento, buscaAgendamentosID, reAgendar, cancelaAgendamento];
}
