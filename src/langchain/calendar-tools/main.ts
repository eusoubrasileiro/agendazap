import { tool } from "@langchain/core/tools";
import { DateTime } from "luxon";
import { scheduleEventSchema, nextAvailableSlot, createEventSchema, rescheduleEventSchema, cancelEventSchema } from "./schemas";
import { resolveToolContext, formatEventForViewer, ZONE, assertEventOwnership, LIMIT_TOOL_RESULTS } from "./utils";
import { computeNextAvailableSlots } from "./availability/core";
import { presentAvailabilitySlots } from "./availability/presentation";
import { resolveServiceByName } from "./services";
export { registerAgentConfigResolver } from "./utils";

export const createGoogleCalendarTools = () => {

  // --- Tool: Check Availability ----
  const proximosHorariosDisponiveis = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;

      // Resolve service into a canonical duration (minutes)
      const svc = resolveServiceByName(ctx.services, input.service);
      if ('error' in svc) {
        const sugs = svc.suggestions?.length ? ` Sugestões: ${svc.suggestions.join(', ')}` : '';
        return `${svc.error}${sugs}`;
      }
      const durationMinutes = svc.service.duration;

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
          durationMinutes,
        }
      );

      const now = DateTime.now().setZone(ZONE);
      const limit = LIMIT_TOOL_RESULTS;
      return presentAvailabilitySlots({
        slots: results,
        durationMinutes,
        requestStartDay: input.dayStart,
        requestEndDay: input.dayEnd,
        now,
        limit,
        businessStartHour: ctx.startOfBusinessHours,
        businessEndHour: ctx.endOfBusinessHours,
        maxAdvanceDays: ctx.booking.maxAdvanceDays,
        allowedWeekdays: ctx.allowedWeekdays,
      });
    },
    {
      name: "proximos_horarios_disponiveis",
      description:
      `Retorna até ${LIMIT_TOOL_RESULTS} próximos horários disponíveis desde startDay até endDay (buffer aplicado somente em volta de eventos, não nos limites do expediente/intervalo).`,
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

      const summary = events.map(ev => formatEventForViewer(ev, ctx.customerId)).join("\n");
      return `Encontrado ${events.length} evento(s):\n${summary}`;
    },
    {
      name: "busca_agendamentos_id",
      description: "Lista agendamentos com IDs.",
      schema: scheduleEventSchema,
    }
  );

  const criaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId, customerId, startOfBusinessHours, endOfBusinessHours, booking, lunchBreak, allowedWeekdays } = ctx;

      // Build summary automatically from service + clientName
      // Compute time range in the business timezone
      const startDT = input.startTime;
      // Resolve service duration by name
      const svc = resolveServiceByName(ctx.services, input.service);
      if ('error' in svc) {
        const sugs = svc.suggestions?.length ? ` Sugestões: ${svc.suggestions.join(', ')}` : '';
        return `${svc.error}${sugs}`;
      }
      const endDT = startDT.plus({ minutes: svc.service.duration });
      const summary = `${svc.service.name} - ${input.clientName}`;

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
            extendedProperties: { private: { customer_id: customerId } },
          }          
        }
      );
      return `Agendamento criado. ID: ${data.id ?? ""}`;
    },
    {
      name: "cria_agendamento",
      description:
        "Cria um novo agendamento.",
      schema: createEventSchema,
    }
  );


  const reAgendar = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId, customerId, startOfBusinessHours, endOfBusinessHours, booking, lunchBreak, allowedWeekdays } = ctx;;
      // Compute time range in the business timezone
      const startDT = input.startTime;
      // Resolve service duration by name (new contract: reschedule with service + startTime)
      const svc = resolveServiceByName(ctx.services, input.service);
      if ('error' in svc) {
        const sugs = svc.suggestions?.length ? ` Sugestões: ${svc.suggestions.join(', ')}` : '';
        return `${svc.error}${sugs}`;
      }
      const endDT = startDT.plus({ minutes: svc.service.duration });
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
      const ok = await assertEventOwnership(calendar, calendarId, input.ID, customerId);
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
        "Reagenda um agendamento existente pelo seu ID (obtenha via busca_agendamentos_id)",
      schema: rescheduleEventSchema,
    }
  );


  const cancelaAgendamento = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId, customerId } = ctx;

      // Permission check: verify event ownership matches current costumer
      {
        const ok = await assertEventOwnership(calendar, calendarId, input.ID, customerId);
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
