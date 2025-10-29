import { tool } from "@langchain/core/tools";
import { DateTime } from "luxon";
import { scheduleEventSchema, nextAvailableSlot, createEventSchema, rescheduleEventSchema, cancelEventSchema } from "./schemas";
import { resolveToolContext, formatEventForViewer, ZONE, assertEventOwnership } from "./utils";
import { computeNextAvailableSlots } from "./availability";
export { registerAgentConfigResolver } from "./utils";

export const createGoogleCalendarTools = () => {

  // --- Tool: Check Availability ----
  const proximosHorariosDisponiveis = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;

      const results = await computeNextAvailableSlots(
        {
          calendar: ctx.calendar,
          calendarId: ctx.calendarId,
          startOfBusinessHours: ctx.startOfBusinessHours,
          endOfBusinessHours: ctx.endOfBusinessHours,
          booking: ctx.booking,
          lunchBreak: ctx.lunchBreak,
          allowedWeekdays: ctx.allowedWeekdays,
        },
        {
          dayStart: input.dayStart,
          dayEnd: input.dayEnd,
          durationMinutes: input.durationMinutes,
        }
      );

      if (results.length === 0) {
        return "Sem horários disponíveis no período.";
      }

      // Show date when multi-day search OR when suggestions spill into a different day than requested
      const inputDay = input.dayStart.startOf('day');
      const showDate = Boolean(input.dayEnd) || results.some(d => !DateTime.fromJSDate(d).hasSame(inputDay, 'day'));
      const response = "Próximos horários disponíveis (até 3):\n" +
        results
          .map((d) => showDate
            ? `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
            : `timeStart: ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
          )
          .join("\n");

      return response;
    },
    {
      name: "proximos_horarios_disponiveis",
      description:
      "Retorna até 3 próximos horários disponíveis desde startDay até endDay (buffer aplicado somente em volta de eventos, não nos limites do expediente/intervalo).",
    schema: nextAvailableSlot,
    }
  );

  // --- Tool: List Events ----
  const buscaAgendamentosID = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId } = ctx;
      // Compute time range in the business timezone
      const startDT = input.timeStart;
      const endDT = input.timeEnd;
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

      const summary = events.map(ev => formatEventForViewer(ev, ctx.costumerId)).join("\n");
      return `Encontrado ${events.length} evento(s):\n${summary}`;
    },
    {
      name: "busca_agendamentos_id",
      description: "Lista serviços agendados com IDs desde timeStart até timeEnd (mascara descrições de eventos de outros clientes como 'informação-privada').",
      schema: scheduleEventSchema,
    }
  );

  const criaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId, costumerId, startOfBusinessHours, endOfBusinessHours, booking, lunchBreak, allowedWeekdays } = ctx;

      const summary = input.summary + ` - ${input.clientName}`;
      // Compute time range in the business timezone
      const startDT = input.startTime;
      const endDT = startDT.plus({ minutes: input.durationMinutes });

      const now = DateTime.now().setZone(ZONE);
      const slotSize = Math.max(5, Number(booking?.slotSizeMinutes ?? 15));
      const minNotice = Math.max(0, Number(booking?.minNoticeMinutes ?? 60));
      const bufferMin = Math.max(0, Number(booking?.bufferMinutes ?? 0));
      // Enforce weekday policy
      if (!allowedWeekdays.has(startDT.weekday)) {
        return `Dia selecionado (${startDT.toFormat('cccc')}) não faz parte dos dias de funcionamento.`;
      }
      // Enforce min notice
      if (startDT.toSeconds() < now.plus({ minutes: minNotice }).toSeconds()) {
        return `Horário muito próximo. Requer antecedência mínima de ${minNotice} minutos.`;
      }
      // Enforce start alignment to slot grid
      if ((startDT.minute % slotSize) !== 0 || startDT.second !== 0) {
        return `Horário de início deve alinhar ao grid de ${slotSize} minutos (ex.: 09:00, 09:15, 09:30).`;
      }

      // Check if within business hours (in local business timezone)
      if (startDT.hour < startOfBusinessHours || startDT.hour >= endOfBusinessHours) {
        return `Horário de início (${startDT.toFormat('HH:mm')}) fora do horário comercial (${startOfBusinessHours}:00 - ${endOfBusinessHours}:00).`;
      }
      if (endDT.hour < startOfBusinessHours || endDT.hour > endOfBusinessHours || (endDT.hour === endOfBusinessHours && endDT.minute > 0)) {
        return `Horário de término (${endDT.toFormat('HH:mm')}) fora do horário comercial (${startOfBusinessHours}:00 - ${endOfBusinessHours}:00).`;
      }

      // Lunch break exclusion
      if (lunchBreak) {
        const lbStart = startDT.set({ hour: lunchBreak.startHour, minute: lunchBreak.startMinute});
        const lbEnd = startDT.set({ hour: lunchBreak.endHour, minute: lunchBreak.endMinute });
        const overlapsLunch = startDT < lbEnd && endDT > lbStart;
        if (overlapsLunch) {
          return `Horário solicitado coincide com intervalo de almoço (${lbStart.toFormat('HH:mm')}–${lbEnd.toFormat('HH:mm')}).`;
        }
      }

      // Max advance enforcement
      const maxAdvanceDays = Number(booking?.maxAdvanceDays ?? 90);
      if (startDT.toSeconds() > now.plus({ days: maxAdvanceDays }).toSeconds()) {
        return `Horário muito distante. Máximo ${maxAdvanceDays} dias de antecedência.`;
      }

      // Conflict check with buffer window
      {
        const fb = await calendar.freebusy.query({
          requestBody: {
            timeMin: startDT.minus({ minutes: bufferMin }).toUTC().toISO(),
            timeMax: endDT.plus({ minutes: bufferMin }).toUTC().toISO(),
            timeZone: ZONE,
            items: [{ id: calendarId }],
          },
        });
        const conflicts = fb.data.calendars?.[calendarId]?.busy ?? [];
        if (conflicts.length > 0) {
          return "Conflito com outro agendamento no período (considerando buffer).";
        }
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
      const { calendar, calendarId, costumerId, startOfBusinessHours, endOfBusinessHours, booking, lunchBreak, allowedWeekdays } = ctx;;
      // Compute time range in the business timezone
      const startDT = input.startTime;
      const endDT = input.endTime;
      const now = DateTime.now().setZone(ZONE);
      const slotSize = Math.max(5, Number(booking?.slotSizeMinutes ?? 15));
      const minNotice = Math.max(0, Number(booking?.minNoticeMinutes ?? 60));
      const bufferMin = Math.max(0, Number(booking?.bufferMinutes ?? 0));
      // Enforce weekday policy
      if (!allowedWeekdays.has(startDT.weekday)) {
        return `Dia selecionado (${startDT.toFormat('cccc')}) não faz parte dos dias de funcionamento.`;
      }

      // Enforce min notice
      if (startDT.toSeconds() < now.plus({ minutes: minNotice }).toSeconds()) {
        return `Horário muito próximo. Requer antecedência mínima de ${minNotice} minutos.`;
      }
      // Enforce start alignment to slot grid
      if ((startDT.minute % slotSize) !== 0) {
        return `Horário de início deve alinhar ao grid de ${slotSize} minutos (ex.: 09:00, 09:15, 09:30).`;
      }
      // Check if within business hours
      if (startDT.hour < startOfBusinessHours || startDT.hour >= endOfBusinessHours) {
        return `Horário de início (${startDT.toFormat('HH:mm')}) fora do horário comercial (${startOfBusinessHours}:00 - ${endOfBusinessHours}:00).`;
      }
      if (endDT.hour < startOfBusinessHours || endDT.hour > endOfBusinessHours || (endDT.hour === endOfBusinessHours && endDT.minute > 0)) {
        return `Horário de término (${endDT.toFormat('HH:mm')}) fora do horário comercial (${startOfBusinessHours}:00 - ${endOfBusinessHours}:00).`;
      }
      // Permission check: verify event ownership matches current costumer
      const ok = await assertEventOwnership(calendar, calendarId, input.ID, costumerId);
      if (ok !== true) return ok;
      // Conflict check with buffer window
      {
        const fb = await calendar.freebusy.query({
          requestBody: {
            timeMin: startDT.minus({ minutes: bufferMin }).toUTC().toISO(),
            timeMax: endDT.plus({ minutes: bufferMin }).toUTC().toISO(),
            timeZone: ZONE,
            items: [{ id: calendarId }],
          },
        });
        const conflicts = fb.data.calendars?.[calendarId]?.busy ?? [];
        if (conflicts.length > 0) {
          return "Conflito com outro agendamento no período (considerando buffer).";
        }
      }

      // Lunch break exclusion
      if (lunchBreak) {
        const lbStart = startDT.set({ hour: lunchBreak.startHour, minute: lunchBreak.startMinute});
        const lbEnd = startDT.set({ hour: lunchBreak.endHour, minute: lunchBreak.endMinute});
        const overlapsLunch = startDT < lbEnd && endDT > lbStart;
        if (overlapsLunch) {
          return `Horário solicitado coincide com intervalo de almoço (${lbStart.toFormat('HH:mm')}–${lbEnd.toFormat('HH:mm')}).`;
        }
      }

      // Max advance enforcement
      const maxAdvanceDays = Number(booking?.maxAdvanceDays ?? 90);
      if (startDT.toSeconds() > now.plus({ days: maxAdvanceDays }).toSeconds()) {
        return `Horário muito distante. Máximo ${maxAdvanceDays} dias de antecedência.`;
      }

      // Use patch to avoid overwriting metadata
      await calendar.events.patch({
        calendarId,
        eventId: input.ID,
        requestBody: {
          start: { dateTime: startDT.toUTC().toISO() },
          end: { dateTime: endDT.toUTC().toISO() },
        },
      });
      return `Agendamento ${input.ID} reagendado.`;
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

      // Permission check: verify event ownership matches current costumer
      {
        const ok = await assertEventOwnership(calendar, calendarId, input.ID, costumerId);
        if (ok !== true) return ok;
      }
      await calendar.events.delete(
        { 
          calendarId, 
          eventId: input.ID 
        }
        );
      return `Agendamento ${input.ID} cancelado.`;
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
