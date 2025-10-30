import { tool } from "@langchain/core/tools";
import { DateTime } from "luxon";
import { scheduleEventSchema, nextAvailableSlot, createEventSchema, rescheduleEventSchema, cancelEventSchema } from "./schemas";
import { resolveToolContext, formatEventForViewer, ZONE, assertEventOwnership, LIMIT_TOOL_RESULTS } from "./utils";
import { computeNextAvailableSlots } from "./availability";
import { resolveServiceByName } from "./services";
export { registerAgentConfigResolver } from "./utils";

export const summarizeDaySlots = (
  daySlots: DateTime[],
  durationMinutes: number,
  businessStartHour: number,
  businessEndHour: number,
  limit: number,
): string => {
  if (daySlots.length === 0) return '';
  const sorted = [...daySlots].sort((a, b) => a.toMillis() - b.toMillis());
  const first = sorted[0];
  const last = sorted[sorted.length - 1].plus({ minutes: durationMinutes });
  const step = sorted.length > 1
    ? Math.round(sorted[1].diff(sorted[0], 'minutes').minutes)
    : durationMinutes;
  const contiguous = sorted.every((slot, idx) => {
    if (idx === 0) return true;
    const diff = Math.round(slot.diff(sorted[idx - 1], 'minutes').minutes);
    return diff === step;
  });
  const businessMinutes = (businessEndHour - businessStartHour) * 60;
  const expectedCount = Math.floor(businessMinutes / step);
  const startsAtOpen = first.hour === businessStartHour && first.minute === 0;
  const endsAtClose = last.hour === businessEndHour && last.minute === 0;
  const meetsLimit = sorted.length >= Math.min(expectedCount, limit);
  const looksFullDay = contiguous && startsAtOpen && endsAtClose && meetsLimit;

  if (looksFullDay) {
    return 'dia livre';
  }

  const formatted = sorted.map(dt => dt.setLocale('pt-BR').toFormat('HH:mm'));
  const preview = formatted.slice(0, 3).join(', ');
  return formatted.length > 3 ? `${preview}...` : preview;
};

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

      // Build contextual header with short, clear messages to guide the agent
      // Context flags below let us explain WHY the results look a certain way.
      // We keep it simple and consistent in pt-BR.
      const now = DateTime.now().setZone(ZONE);
      const startH = ctx.startOfBusinessHours;
      const endH = ctx.endOfBusinessHours;
      const isSingle = !input.dayEnd; // single-day vs. multi-day request
      const inputDay = input.dayStart.startOf('day');
      const requestedAllowed = ctx.allowedWeekdays.has(inputDay.weekday); // requested day is a working day
      const todaySame = now.hasSame(inputDay, 'day'); // request refers to today
      const beforeOpen = isSingle && todaySame && now.hour < startH; // before opening today
      const afterHours = isSingle && todaySame && now.hour >= endH;  // after business hours today
      const limitDate = now.plus({ days: ctx.booking.maxAdvanceDays }).endOf('day');
      const rangeTrimmed = Boolean(input.dayEnd) && input.dayEnd.endOf('day') > limitDate; // range exceeds maxAdvanceDays
      // Results on a different day than requested (e.g., rolled to próximo dia útil)
      const resultsOnDifferentDay = results.length > 0 && results.some(d => !DateTime.fromJSDate(d).hasSame(inputDay, 'day'));

      const header: string[] = [];
      const fmtHH = (n: number) => String(n).padStart(2, '0');
      const fmtDays = (set: Set<number>) => {
        const map: Record<number, string> = { 1: 'seg', 2: 'ter', 3: 'qua', 4: 'qui', 5: 'sex', 6: 'sáb', 7: 'dom' };
        return Array.from(set).sort((a,b)=>a-b).map(d => map[d] ?? String(d)).join(', ');
      };

      if (isSingle && !requestedAllowed) {
        header.push(`Esse dia (${inputDay.setLocale('pt-BR').toFormat('cccc')}) não faz parte dos dias de funcionamento (Dias: ${fmtDays(ctx.allowedWeekdays)}).`);
      } else if (isSingle && todaySame && afterHours) {
        header.push('Hoje o expediente já terminou.');
      } else if (isSingle && todaySame && beforeOpen) {
        header.push(`Ainda não abrimos (funcionamento ${fmtHH(startH)}:00–${fmtHH(endH)}:00).`);
      }

      if (rangeTrimmed) {
        header.push(`Período ajustado ao limite de antecedência (${ctx.booking.maxAdvanceDays} dias).`);
      }

      if (results.length === 0) {
        if (input.dayEnd) {
          let anyAllowed = false;
          let d = inputDay;
          while (d <= input.dayEnd) {
            if (ctx.allowedWeekdays.has(d.weekday)) { anyAllowed = true; break; }
            d = d.plus({ days: 1 });
          }
          if (!anyAllowed) {
            header.push('Os dias solicitados estão fora dos dias de funcionamento. Tente outro período.');
          } else {
            header.push('Sem horários disponíveis no período.');
          }
        } else {
          header.push('Sem horários disponíveis no período.');
        }
        return header.join('\n');
      }

      // Show date when multi-day OR when results are for a different day than requested
      const showDate = Boolean(input.dayEnd) || resultsOnDifferentDay;
      const slots = results.map((d) => DateTime.fromJSDate(d).setZone(ZONE));
      if (resultsOnDifferentDay) {
        const firstDay = slots[0].setLocale('pt-BR').toFormat('dd/LL');
        header.push(`Sugestões para ${firstDay}:`); // make explicit that we are suggesting another day
      }

      const limit = LIMIT_TOOL_RESULTS; // configurable cap via env
      const formattedSlots = slots.map((slot) =>
        showDate
          ? slot.setLocale('pt-BR').toFormat('dd/LL HH:mm')
          : slot.setLocale('pt-BR').toFormat('HH:mm')
      );

      const firstSlot = slots[0];
      const lastSlot = slots[slots.length - 1].plus({ minutes: durationMinutes });
      const hasStep = slots.length > 1
        ? slots[1].diff(slots[0], 'minutes').minutes
        : null;
      const isContiguous = hasStep !== null && slots.every((slot, idx) => {
        if (idx === 0) return true;
        const diff = slot.diff(slots[idx - 1], 'minutes').minutes;
        return Math.round(diff) === Math.round(hasStep);
      });
      const totalSpan = lastSlot.diff(firstSlot, 'minutes').minutes;

      const dayLabel = (!showDate && todaySame)
        ? 'hoje'
        : firstSlot.setLocale('pt-BR').toFormat('dd/LL');

      const localizedFirst = firstSlot.setLocale('pt-BR');
      const localizedLast = lastSlot.setLocale('pt-BR');

      const intervalMinutes = hasStep ?? durationMinutes;

      const grouped: Record<string, DateTime[]> = slots.reduce((acc, slot) => {
        const key = slot.toISODate();
        if (!acc[key]) acc[key] = [];
        acc[key].push(slot);
        return acc;
      }, {} as Record<string, DateTime[]>);
      const groupedKeys = Object.keys(grouped).sort();

      const headerLineSingle = `Próximos horários disponíveis em ${dayLabel} (até ${limit} mostrados):`;
      const summaryLine = (isContiguous && totalSpan >= 240)
        ? `Faixa livre das ${localizedFirst.toFormat('HH:mm')} às ${localizedLast.toFormat('HH:mm')} (intervalos de ${Math.round(intervalMinutes)} min).`
        : null;

      if (groupedKeys.length === 1) {
        const sole = grouped[groupedKeys[0]].map(slot => slot.setLocale('pt-BR').toFormat('HH:mm'));
        const slotLines = sole.map((value) => `- ${value}`);
        return [...header, headerLineSingle, summaryLine, ...slotLines].filter(Boolean).join('\n');
      }

      const headerLineRange = `Próximos horários disponíveis no período (até ${limit} mostrados):`;
      const dayLines = groupedKeys.map((key) => {
        const label = DateTime.fromISO(key, { zone: ZONE }).setLocale('pt-BR').toFormat('dd/LL');
        const descriptor = summarizeDaySlots(
          grouped[key],
          durationMinutes,
          ctx.startOfBusinessHours,
          ctx.endOfBusinessHours,
          limit,
        );
        return `- ${label} ${descriptor}`;
      });

      return [...header, headerLineRange, ...dayLines].filter(Boolean).join('\n');
    },
    {
      name: "proximos_horarios_disponiveis",
      description:
      `Retorna próximos horários disponíveis`,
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
      description: "Lista serviços agendados com IDs desde timeStart até timeEnd (mascara descrições de eventos de outros clientes como 'informação-privada').",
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
        "Cria um novo agendamento com clientName, service e startTime (a duração é calculada pelo serviço).",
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
        "Reagenda um serviço existente pelo seu ID (obtenha via busca_agendamentos_id) usando service + novo startTime (a duração é calculada pelo serviço).",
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
