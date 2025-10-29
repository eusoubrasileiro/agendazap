import { tool } from "@langchain/core/tools";
import { DateTime } from "luxon";
import { Interval, invertToFree, mergeBusy, toDate, ceilToStep, subtractIntervals, lcm, alignForward } from "./free-slots";
import { scheduleEventSchema, nextAvailableSlot, createEventSchema, rescheduleEventSchema, cancelEventSchema } from "./schemas";
import { resolveToolContext, formatEvent, ZONE, assertEventOwnership } from "./utils";
export { registerAgentConfigResolver } from "./utils";

export const createGoogleCalendarTools = () => {

  // --- Tool: Check Availability ----
  const proximosHorariosDisponiveis = tool(
    async (input, config) => {
      const ctx = resolveToolContext(config);
      if ("error" in ctx) return ctx.error;
      const { calendar, calendarId, startOfBusinessHours, endOfBusinessHours, booking, lunchBreak } = ctx;
      const now = DateTime.now().setZone(ZONE);
      let { dayStart, dayEnd, durationMinutes } = nextAvailableSlot.parse(input);

      // start businessHours boundary 
      let startDT = dayStart.set({ hour: startOfBusinessHours});
      // Today after hours: early exit when dayEnd is not provided
      if (!dayEnd && now.hasSame(startDT, "day") && now.hour >= endOfBusinessHours) {
        return "O expediente já acabou hoje.";
      }
      // If user asked for today 
      if (now.hasSame(startDT, "day")){      
        // but if we're past business hours, move to next day at business start
        if (now.hour >= endOfBusinessHours) {
          startDT = startDT.plus({ days: 1 }).set({ hour: startOfBusinessHours });
        }  
        else // align to now
          startDT = DateTime.now().setZone(ZONE); // move to now 
      }
      // end businessHours boundary or empty endDay
      let endDT = dayEnd
        ? dayEnd.set({ hour: endOfBusinessHours })
        : startDT.set({ hour: endOfBusinessHours });
      // Enforce max advance window - maximos dias de antecedência
      const maxAdvanceLimit = now.plus({ days: booking.maxAdvanceDays });
      endDT = endDT > maxAdvanceLimit ? maxAdvanceLimit : endDT;
      // Align startDT to slot grid
      const step = booking.slotSizeMinutes; // base grid granularity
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
      let free = invertToFree(mergeBusy(busy), day) as BusyWithFlags[]; // is sorted from earlier to later
      // cap end of free slots to business hours -
      for (const slot of free) {
        // in case of multiple days search
        if (slot.start.getHours() < startOfBusinessHours) { 
          slot.start.setHours(startOfBusinessHours, 0, 0, 0);
          slot.fromStart = true;
        }
        if (slot.end.getHours() > endOfBusinessHours) {
          slot.end.setHours(endOfBusinessHours, 0, 0, 0);
          slot.toEnd = true;
        }
      }

      // Remove lunch break from free intervals, if configured
      if (lunchBreak) {
        const blocks: Interval[] = [];
        let d = startDT.startOf("day");
        const last = endDT;
        while (d <= last) {
          const lbStart = d.set({ hour: lunchBreak.startHour, minute: lunchBreak.startMinute, second: 0, millisecond: 0 }).toJSDate();
          const lbEnd = d.set({ hour: lunchBreak.endHour, minute: lunchBreak.endMinute, second: 0, millisecond: 0 }).toJSDate();
          if (lbEnd > lbStart) {
            blocks.push({ start: lbStart, end: lbEnd });
          }
          d = d.plus({ days: 1 });
        }
        free = subtractIntervals(free, blocks) as BusyWithFlags[];
      }

      // 2) Greedy "earliest fit"
      // Earliest start must respect min notice
      const earliest = new Date(
        Math.max(
          day.start.getTime(),
          now.plus({ minutes: booking.minNoticeMinutes }).toJSDate().getTime(),
        ),
      );
      const needMs = durationMinutes * 60_000;

      // Enumerate all grid-aligned starts inside each free gap
      const bufferMs = booking.bufferMinutes * 60_000;
      // compute lcm for service-aligned stepping
      const serviceStepMinutes = ((): number => {
        // duration may be any int; ensure >= step
        const base = Math.max(step, durationMinutes);
        // import lcm from helpers
        return lcm(step, durationMinutes);
      })();
      const maxSuggestions = 10;
      const results: Date[] = [];
      outer: for (const gap of free) {
        let cursor = new Date(Math.max(gap.start.getTime(), earliest.getTime()));
        // Anchor to the business start for the gap day
        const anchor = DateTime.fromJSDate(cursor).set({ hour: startOfBusinessHours, minute: 0, second: 0, millisecond: 0 }).toJSDate();
        // Align forward to next service-aligned tick relative to anchor
        cursor = alignForward(cursor, serviceStepMinutes, anchor);
        while (true) {
          const end = new Date(cursor.getTime() + needMs);
          const startWithBuf = new Date(cursor.getTime() - bufferMs);
          const endWithBuf = new Date(end.getTime() + bufferMs);
          if (startWithBuf >= gap.start && endWithBuf <= gap.end) {
            results.push(new Date(cursor.getTime()));
            if (results.length >= maxSuggestions) break outer;
          }
          // Next grid slot for this service
          cursor = new Date(cursor.getTime() + serviceStepMinutes * 60_000);
          if (cursor.getTime() + needMs > gap.end.getTime()) break; // no space left in this gap
        }
      }

      let response: string = "";
      if (results.length === 0) {
        response = "Sem horários disponíveis no período.";
      } 
      else {
        const showDate = Boolean(dayEnd);
        response = "Próximos horários disponíveis:\n" +
          results
            .map((d) => showDate
              ? `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
              : `timeStart: ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
            )
            .join("\n");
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
      const { calendar, calendarId, costumerId, startOfBusinessHours, endOfBusinessHours, booking, lunchBreak } = ctx;

      const parsed = createEventSchema.parse(input);
      const summary = parsed.summary + ` - ${parsed.clientName}`;
      // Compute time range in the business timezone
      const startDT = parsed.startTime;
      const endDT = startDT.plus({ minutes: parsed.durationMinutes });

      const now = DateTime.now().setZone(ZONE);
      const slotSize = Math.max(5, Number(booking?.slotSizeMinutes ?? 15));
      const minNotice = Math.max(0, Number(booking?.minNoticeMinutes ?? 60));
      const bufferMin = Math.max(0, Number(booking?.bufferMinutes ?? 5));
      // Enforce min notice
      if (startDT.toMillis() < now.plus({ minutes: minNotice }).toMillis()) {
        return `Horário muito próximo. Requer antecedência mínima de ${minNotice} minutos.`;
      }
      // Enforce start alignment to slot grid
      if ((startDT.minute % slotSize) !== 0 || startDT.second !== 0) {
        return `Horário de início deve alinhar ao grid de ${slotSize} minutos (ex.: 09:00, 09:15, 09:30).`;
      }
      // Enforce duration to be multiple of slot size
      if ((parsed.durationMinutes % slotSize) !== 0) {
        return `Duração deve ser múltipla de ${slotSize} minutos.`;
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
        const lbStart = startDT.set({ hour: lunchBreak.startHour, minute: lunchBreak.startMinute, second: 0, millisecond: 0 });
        const lbEnd = startDT.set({ hour: lunchBreak.endHour, minute: lunchBreak.endMinute, second: 0, millisecond: 0 });
        const overlapsLunch = startDT < lbEnd && endDT > lbStart;
        if (overlapsLunch) {
          return `Horário solicitado coincide com intervalo de almoço (${lbStart.toFormat('HH:mm')}–${lbEnd.toFormat('HH:mm')}).`;
        }
      }

      // Max advance enforcement
      const maxAdvanceDays = Number(booking?.maxAdvanceDays ?? 90);
      if (startDT.toMillis() > now.plus({ days: maxAdvanceDays }).toMillis()) {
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
      const { calendar, calendarId, costumerId, startOfBusinessHours, endOfBusinessHours, booking, lunchBreak } = ctx;

      const parsed = rescheduleEventSchema.parse(input);
      // Compute time range in the business timezone
      const startDT = parsed.startTime;
      const endDT = parsed.endTime;
      const now = DateTime.now().setZone(ZONE);
      const slotSize = Math.max(5, Number(booking?.slotSizeMinutes ?? 15));
      const minNotice = Math.max(0, Number(booking?.minNoticeMinutes ?? 60));
      const bufferMin = Math.max(0, Number(booking?.bufferMinutes ?? 5));

      // Enforce min notice
      if (startDT.toMillis() < now.plus({ minutes: minNotice }).toMillis()) {
        return `Horário muito próximo. Requer antecedência mínima de ${minNotice} minutos.`;
      }
      // Enforce start alignment to slot grid
      if ((startDT.minute % slotSize) !== 0 || startDT.second !== 0) {
        return `Horário de início deve alinhar ao grid de ${slotSize} minutos (ex.: 09:00, 09:15, 09:30).`;
      }
      // Enforce duration to be multiple of slot size
      const durationMinutes = Math.round((endDT.toMillis() - startDT.toMillis()) / 60000);
      if ((durationMinutes % slotSize) !== 0) {
        return `A duração reagendada deve ser múltipla de ${slotSize} minutos.`;
      }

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
        const lbStart = startDT.set({ hour: lunchBreak.startHour, minute: lunchBreak.startMinute, second: 0, millisecond: 0 });
        const lbEnd = startDT.set({ hour: lunchBreak.endHour, minute: lunchBreak.endMinute, second: 0, millisecond: 0 });
        const overlapsLunch = startDT < lbEnd && endDT > lbStart;
        if (overlapsLunch) {
          return `Horário solicitado coincide com intervalo de almoço (${lbStart.toFormat('HH:mm')}–${lbEnd.toFormat('HH:mm')}).`;
        }
      }

      // Max advance enforcement
      const maxAdvanceDays = Number(booking?.maxAdvanceDays ?? 90);
      if (startDT.toMillis() > now.plus({ days: maxAdvanceDays }).toMillis()) {
        return `Horário muito distante. Máximo ${maxAdvanceDays} dias de antecedência.`;
      }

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
