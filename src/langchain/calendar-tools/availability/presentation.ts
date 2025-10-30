// Availability presentation layer.
// ---------------------------------------------------------------------------
// These helpers focus on describing scheduling data so the downstream agent
// receives clear, human-like context instead of raw slot listings. By
// narrating availability (not just dumping timestamps) we reduce the risk of
// hallucinated conclusions, keep the assistant grounded on what is really
// possible, and provide compact guidance that scales even when the slot list is
// long. Treat this as the "voice" of the availability tool: every change here
// should preserve clarity, cover edge cases (lunch, buffers, after-hours), and
// give simpler models enough context to act without hesitation.

import { DateTime } from "luxon";

import { ZONE } from "../utils";

/**
 * Collapses a set of slots on the same day into a short descriptor so callers
 * can quickly understand coverage (e.g., "dia livre" or a preview list).
 */
export const summarizeDaySlots = (
  daySlots: DateTime[],
  durationMinutes: number,
  businessStartHour: number,
  businessEndHour: number,
  limit: number,
): string => {
  if (daySlots.length === 0) return "";
  const sorted = [...daySlots].sort((a, b) => a.toMillis() - b.toMillis());
  const first = sorted[0];
  const last = sorted[sorted.length - 1].plus({ minutes: durationMinutes });
  const step = sorted.length > 1
    ? Math.round(sorted[1].diff(sorted[0], "minutes").minutes)
    : durationMinutes;
  const contiguous = sorted.every((slot, idx) => {
    if (idx === 0) return true;
    const diff = Math.round(slot.diff(sorted[idx - 1], "minutes").minutes);
    return diff === step;
  });
  const businessMinutes = (businessEndHour - businessStartHour) * 60;
  const expectedCount = Math.floor(businessMinutes / step);
  const startsAtOpen = first.hour === businessStartHour && first.minute === 0;
  const endsAtClose = last.hour === businessEndHour && last.minute === 0;
  const meetsLimit = sorted.length >= Math.min(expectedCount, limit);
  const looksFullDay = contiguous && startsAtOpen && endsAtClose && meetsLimit;

  if (looksFullDay) {
    return "dia livre";
  }

  const formatted = sorted.map(dt => dt.setLocale("pt-BR").toFormat("HH:mm"));
  const preview = formatted.slice(0, 3).join(", ");
  return formatted.length > 3 ? `${preview}...` : preview;
};

const fmtDays = (set: Set<number>): string => {
  const map: Record<number, string> = { 1: "seg", 2: "ter", 3: "qua", 4: "qui", 5: "sex", 6: "sáb", 7: "dom" };
  return Array.from(set).sort((a, b) => a - b).map(d => map[d] ?? String(d)).join(", ");
};

const fmtHour = (n: number): string => String(n).padStart(2, "0");

type AvailabilityPresentationParams = {
  slots: Date[];
  durationMinutes: number;
  requestStartDay: DateTime;
  requestEndDay?: DateTime;
  now: DateTime;
  limit: number;
  businessStartHour: number;
  businessEndHour: number;
  maxAdvanceDays: number;
  allowedWeekdays: Set<number>;
};

/**
 * Builds the full availability message (headers + slot listing) that the tool
 * returns to the agent. Responsibility: explain why suggestions look the way
 * they do, surface constraints, and keep the list approachable for smaller
 * models consuming the output.
 */
export function presentAvailabilitySlots(params: AvailabilityPresentationParams): string {
  const {
    slots: rawSlots,
    durationMinutes,
    requestStartDay,
    requestEndDay,
    now,
    limit,
    businessStartHour,
    businessEndHour,
    maxAdvanceDays,
    allowedWeekdays,
  } = params;

  const isSingle = !requestEndDay;
  const inputDay = requestStartDay.startOf("day");
  const requestedAllowed = allowedWeekdays.has(inputDay.weekday);
  const todaySame = now.hasSame(inputDay, "day");
  const beforeOpen = isSingle && todaySame && now.hour < businessStartHour;
  const afterHours = isSingle && todaySame && now.hour >= businessEndHour;
  const limitDate = now.plus({ days: maxAdvanceDays }).endOf("day");
  const rangeTrimmed = Boolean(requestEndDay) && requestEndDay!.endOf("day") > limitDate;

  const header: string[] = [];

  if (isSingle && !requestedAllowed) {
    header.push(`Esse dia (${inputDay.setLocale("pt-BR").toFormat("cccc")}) não faz parte dos dias de funcionamento (Dias: ${fmtDays(allowedWeekdays)}).`);
  } else if (isSingle && todaySame && afterHours) {
    header.push("Hoje o expediente já terminou.");
  } else if (isSingle && todaySame && beforeOpen) {
    header.push(`Ainda não abrimos (funcionamento ${fmtHour(businessStartHour)}:00–${fmtHour(businessEndHour)}:00).`);
  }

  if (rangeTrimmed) {
    header.push(`Período ajustado ao limite de antecedência (${maxAdvanceDays} dias).`);
  }

  if (rawSlots.length === 0) {
    if (requestEndDay) {
      let anyAllowed = false;
      let cursor = inputDay;
      while (cursor <= requestEndDay) {
        if (allowedWeekdays.has(cursor.weekday)) { anyAllowed = true; break; }
        cursor = cursor.plus({ days: 1 });
      }
      if (!anyAllowed) {
        header.push("Os dias solicitados estão fora dos dias de funcionamento. Tente outro período.");
      } else {
        header.push("Sem horários disponíveis no período.");
      }
    } else {
      header.push("Sem horários disponíveis no período.");
    }
    return header.join("\n");
  }

  const slots = rawSlots.map((d) => DateTime.fromJSDate(d).setZone(ZONE));
  const resultsOnDifferentDay = slots.some(d => !d.hasSame(inputDay, "day"));
  const showDate = Boolean(requestEndDay) || resultsOnDifferentDay;

  if (resultsOnDifferentDay) {
    const firstDay = slots[0].setLocale("pt-BR").toFormat("dd/LL");
    header.push(`Sugestões para ${firstDay}:`);
  }

  const formattedSlots = slots.map((slot) =>
    showDate
      ? slot.setLocale("pt-BR").toFormat("dd/LL HH:mm")
      : slot.setLocale("pt-BR").toFormat("HH:mm"),
  );

  const firstSlot = slots[0];
  const lastSlot = slots[slots.length - 1].plus({ minutes: durationMinutes });
  const hasStep = slots.length > 1
    ? slots[1].diff(slots[0], "minutes").minutes
    : null;
  const isContiguous = hasStep !== null && slots.every((slot, idx) => {
    if (idx === 0) return true;
    const diff = slot.diff(slots[idx - 1], "minutes").minutes;
    return Math.round(diff) === Math.round(hasStep);
  });
  const totalSpan = lastSlot.diff(firstSlot, "minutes").minutes;

  const dayLabel = (!showDate && todaySame)
    ? "hoje"
    : firstSlot.setLocale("pt-BR").toFormat("dd/LL");

  const intervalMinutes = hasStep ?? durationMinutes;

  const grouped: Record<string, DateTime[]> = slots.reduce((acc, slot) => {
    const key = slot.toISODate();
    (acc[key] ??= []).push(slot);
    return acc;
  }, {} as Record<string, DateTime[]>);

  const groupedKeys = Object.keys(grouped).sort();

  const headerLineSingle = `Próximos horários disponíveis em ${dayLabel} (até ${limit} mostrados):`;
  const summaryLine = (isContiguous && totalSpan >= 240)
    ? `Faixa livre das ${firstSlot.setLocale("pt-BR").toFormat("HH:mm")} às ${lastSlot.setLocale("pt-BR").toFormat("HH:mm")} (intervalos de ${Math.round(intervalMinutes)} min).`
    : null;

  if (groupedKeys.length === 1) {
    const sole = grouped[groupedKeys[0]].map(slot => slot.setLocale("pt-BR").toFormat("HH:mm"));
    const slotLines = sole.map((value) => `- ${value}`);
    return [...header, headerLineSingle, summaryLine, ...slotLines].filter(Boolean).join("\n");
  }

  const headerLineRange = `Próximos horários disponíveis no período (até ${limit} mostrados):`;
  const dayLines = groupedKeys.map((key) => {
    const label = DateTime.fromISO(key, { zone: ZONE }).setLocale("pt-BR").toFormat("dd/LL");
    const descriptor = summarizeDaySlots(
      grouped[key],
      durationMinutes,
      businessStartHour,
      businessEndHour,
      limit,
    );
    return `- ${label} ${descriptor}`;
  });

  return [...header, headerLineRange, ...dayLines].filter(Boolean).join("\n");
}
