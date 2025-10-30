import { DateTime } from "luxon";
import { Interval, invertToFree, mergeBusy, toDate, subtractIntervals, lcm, alignForward } from "./free-slots";
import { isAllowedWeekday } from "../../../lib/weekdays";
import { ZONE, LIMIT_TOOL_RESULTS } from "../utils";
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
  allowedWeekdays: Set<number>;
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
  const { calendar, calendarId, startOfBusinessHours, endOfBusinessHours, booking, lunchBreak, allowedWeekdays } = ctx;
  const now = DateTime.now().setZone(ZONE);
  const { durationMinutes } = input;

  const needMs = durationMinutes * 60_000;
  const stepMin = lcm(booking.slotSizeMinutes, durationMinutes);
  const bufferMs = booking.bufferMinutes * 60_000;
  const maxResults = LIMIT_TOOL_RESULTS;
  const results: Date[] = [];

  const maxAdvanceLimit = now.plus({ days: booking.maxAdvanceDays }).endOf("day");

  // ============================================================
  // === Main helper: compute availability for a single day   ===
  // ============================================================
  const computeForDay = async (dayDate: DateTime) => {
    // Skip disallowed days
    if (!isAllowedWeekday(dayDate, allowedWeekdays)) return;

    // Business hours boundaries (keep start anchored to opening for alignment)
    const dayStart = dayDate.set({ hour: startOfBusinessHours, minute: 0, second: 0, millisecond: 0 });
    const dayEnd = dayDate.set({ hour: endOfBusinessHours, minute: 0, second: 0, millisecond: 0 });

    // If this day is today and we're already after business hours, skip this day
    if (now.hasSame(dayStart, "day") && now.hour >= endOfBusinessHours) {
      return;
    }

    // Bounds for freebusy query limited to business hours
    const fb = await calendar.freebusy.query({
      requestBody: {
        timeMin: dayStart.toUTC().toISO(),
        timeMax: dayEnd.toUTC().toISO(),
        timeZone: ZONE,
        items: [{ id: calendarId }],
      },
    });

    const raw = fb.data.calendars?.[calendarId]?.busy ?? [];
    const busy: Interval[] = raw.map((b: any) => ({ start: toDate(b.start), end: toDate(b.end) }));
    // Event-only buffers
    const expandedBusy: Interval[] = busy.map(iv => ({
      start: new Date(iv.start.getTime() - bufferMs),
      end: new Date(iv.end.getTime() + bufferMs),
    }));

    // Free intervals inside business hours window
    const dayInterval: Interval = { start: dayStart.toJSDate(), end: dayEnd.toJSDate() };
    let free = invertToFree(mergeBusy(expandedBusy), dayInterval);

    // Subtract lunch break blocks
    if (lunchBreak) {
      const lbStart = dayDate.set({ hour: lunchBreak.startHour, minute: lunchBreak.startMinute, second: 0, millisecond: 0 }).toJSDate();
      const lbEnd = dayDate.set({ hour: lunchBreak.endHour, minute: lunchBreak.endMinute, second: 0, millisecond: 0 }).toJSDate();
      if (lbEnd > lbStart) {
        free = subtractIntervals(free, [{ start: lbStart, end: lbEnd }]);
      }
    }
    // Greedy "earliest fit"
    // Earliest start must respect min notice and daily window
    const earliest = new Date(
      Math.max(
        dayInterval.start.getTime(),
        now.plus({ minutes: booking.minNoticeMinutes }).toJSDate().getTime(),
      ),
    );

    // Enumerate aligned starts inside each free gap
    outer: for (const gap of free) {
      let cursor = new Date(Math.max(gap.start.getTime(), earliest.getTime()));
      const anchor = dayStart.toJSDate();
      cursor = alignForward(cursor, stepMin, anchor);
      while (true) {
        const end = new Date(cursor.getTime() + needMs);
        if (cursor >= gap.start && end <= gap.end) {
          results.push(new Date(cursor.getTime()));
          if (results.length >= maxResults) break outer;
        }
        cursor = new Date(cursor.getTime() + stepMin * 60_000);
        if (cursor.getTime() + needMs > gap.end.getTime()) break; // no space left
      }
    }
  };

  // Single-day query: compute for that day; if disallowed or after-hours, roll to next allowed day
  if (!input.dayEnd) {
    let dayDate = input.dayStart.startOf("day");
    // If requested day is disallowed, roll forward to the next allowed day
    if (!isAllowedWeekday(dayDate, allowedWeekdays)) {
      do {
        dayDate = dayDate.plus({ days: 1 });
      } while (!isAllowedWeekday(dayDate, allowedWeekdays) && dayDate <= maxAdvanceLimit);
      if (dayDate > maxAdvanceLimit) return [];
    }
    // If request is for today but we are at/after end of business hours, move forward to next allowed day
    if (now.hasSame(dayDate, "day") && now.hour >= endOfBusinessHours) {
      do {
        dayDate = dayDate.plus({ days: 1 });
      } while (!isAllowedWeekday(dayDate, allowedWeekdays) && dayDate <= maxAdvanceLimit);
      if (dayDate > maxAdvanceLimit) return [];
    }
    await computeForDay(dayDate);
    return results;
  }

  // Multi-day query: iterate day by day, skipping disallowed days, until the limit is reached or range exhausted
  let d = input.dayStart.startOf("day");
  const until = DateTime.min(input.dayEnd.endOf("day"), maxAdvanceLimit);
  while (d <= until && results.length < maxResults) {
    await computeForDay(d);
    d = d.plus({ days: 1 });
  }

  return results;
}
