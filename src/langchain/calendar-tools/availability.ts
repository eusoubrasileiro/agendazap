import { DateTime } from "luxon";
import { Interval, invertToFree, mergeBusy, toDate, subtractIntervals, lcm, alignForward } from "./free-slots";
import { ZONE } from "./utils";
import type { BookingConfig } from "../../lib/types";
import type { calendar_v3 } from "googleapis";

export type NormalizedLunchBreak = {
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
};

export type AvailabilityContext = {
  calendar: calendar_v3.Calendar;
  calendarId: string;
  startOfBusinessHours: number;
  endOfBusinessHours: number;
  booking: BookingConfig;
  lunchBreak?: NormalizedLunchBreak;
};

export type AvailabilityInput = {
  dayStart: DateTime; // date in business timezone
  dayEnd?: DateTime; // optional date in business timezone
  durationMinutes: number;
};

// Core availability algorithm extracted from the tool for easier testing
export async function computeNextAvailableSlots(
  ctx: AvailabilityContext,
  input: AvailabilityInput,
): Promise<Date[]> {
  const { calendar, calendarId, startOfBusinessHours, endOfBusinessHours, booking, lunchBreak } = ctx;
  const now = DateTime.now().setZone(ZONE);
  const { durationMinutes } = input;

  // start businessHours boundary
  let startDT = input.dayStart.set({ hour: startOfBusinessHours });
  // Today after hours: early exit support handled by limiting window below
  if (!input.dayEnd && now.hasSame(startDT, "day") && now.hour >= endOfBusinessHours) {
    return [];
  }
  // If user asked for today align to now or next day start if past hours
  if (now.hasSame(startDT, "day")) {
    if (now.hour >= endOfBusinessHours) {
      startDT = startDT.plus({ days: 1 }).set({ hour: startOfBusinessHours });
    } else {
      startDT = DateTime.now().setZone(ZONE);
    }
  }

  // end businessHours boundary or empty endDay
  let endDT = input.dayEnd
    ? input.dayEnd.set({ hour: endOfBusinessHours })
    : startDT.set({ hour: endOfBusinessHours });
  // Enforce max advance window - maximos dias de antecedência
  const maxAdvanceLimit = now.plus({ days: booking.maxAdvanceDays });
  endDT = endDT > maxAdvanceLimit ? maxAdvanceLimit : endDT;

  // 1) Consulta free/busy
  const fb = await calendar.freebusy.query({
    requestBody: {
      timeMin: startDT.toUTC().toISO(),
      timeMax: endDT.toUTC().toISO(),
      timeZone: ZONE,
      items: [{ id: calendarId }],
    },
  });

  const day: Interval = { start: startDT.toJSDate(), end: endDT.toJSDate() };
  const raw = fb.data.calendars?.[calendarId]?.busy ?? [];
  const busy: Interval[] = raw.map((b: any) => ({ start: toDate(b.start), end: toDate(b.end) }));
  // Event-only buffer: expand only around existing events, not at day/lunch boundaries
  const bufferMs = booking.bufferMinutes * 60_000;
  const expandedBusy: Interval[] = busy.map(iv => ({
    start: new Date(iv.start.getTime() - bufferMs),
    end: new Date(iv.end.getTime() + bufferMs),
  }));
  type BusyWithFlags = Interval & { fromStart?: boolean; toEnd?: boolean };
  let free = invertToFree(mergeBusy(expandedBusy), day) as BusyWithFlags[]; // sorted from earlier to later

  // cap end of free slots to business hours
  for (const slot of free) {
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
  // compute lcm for service-aligned stepping
  const serviceStepMinutes = (() => {
    const base = Math.max(booking.slotSizeMinutes, durationMinutes);
    return lcm(booking.slotSizeMinutes, durationMinutes);
  })();

  // Limit returned suggestions to a small, actionable set
  const maxSuggestions = 3;
  const results: Date[] = [];
  outer: for (const gap of free) {
    let cursor = new Date(Math.max(gap.start.getTime(), earliest.getTime()));
    // Anchor to the business start for the gap day
    const anchor = DateTime.fromJSDate(cursor).set({ hour: startOfBusinessHours, minute: 0, second: 0, millisecond: 0 }).toJSDate();
    // Align forward to next service-aligned tick relative to anchor
    cursor = alignForward(cursor, serviceStepMinutes, anchor);
    while (true) {
      const end = new Date(cursor.getTime() + needMs);
      // Event-only buffer: by construction, free gaps already incorporate buffers around events.
      // Do not enforce buffer against day/lunch boundaries here.
      if (cursor >= gap.start && end <= gap.end) {
        results.push(new Date(cursor.getTime()));
        if (results.length >= maxSuggestions) break outer;
      }
      // Next grid slot for this service
      cursor = new Date(cursor.getTime() + serviceStepMinutes * 60_000);
      if (cursor.getTime() + needMs > gap.end.getTime()) break; // no space left in this gap
    }
  }

  return results;
}
