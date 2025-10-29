import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';

import { computeNextAvailableSlots } from '../src/langchain/calendar-tools/availability';
import { ZONE } from '../src/langchain/calendar-tools/utils';
import { defaultBusinessHours, createNormalizedBusiness, businessTypePresets } from '../src/lib/data';
import { lcm } from '../src/langchain/calendar-tools/free-slots';

// Minimal fake Calendar client duck-typed to googleapis calendar_v3.Calendar
type Busy = { start: string; end: string };
function makeFakeCalendar(busyMap: Record<string, Busy[]> = {}) {
  return {
    freebusy: {
      query: async ({ requestBody }: any) => {
        const id = requestBody.items?.[0]?.id as string;
        return { data: { calendars: { [id]: { busy: busyMap[id] ?? [] } } } } as any;
      },
    },
    events: {
      list: async (_: any) => ({ data: { items: [] } }) as any,
      insert: async (_: any) => ({ data: { id: 'fake' } }) as any,
      patch: async (_: any) => ({ data: {} }) as any,
      delete: async (_: any) => ({ data: {} }) as any,
      get: async (_: any) => ({ data: {} }) as any,
    },
  } as any;
}

// Shared agent config for tests
const calendarId = 'primary';
// Build a normalized business config using presets + defaults
const baseBusiness = createNormalizedBusiness({
  name: 'Test Biz',
  businessType: businessTypePresets.salon.businessType,
  services: businessTypePresets.salon.services,
  businessHours: { ...defaultBusinessHours(), launchBreak: { start: '12:00', end: '13:00' } },
  booking: {
    slotSizeMinutes: 15,
    minNoticeMinutes: 60,
    maxAdvanceDays: 30, // default window is enough for tests
    bufferMinutes: 5,
  },
  integrations: { googleCalendar: { connected: true, calendarId } },
}, 'test-thread');

// No need for agent resolver or calendar factory when testing the pure function

function nextAllowedWeekday(daysFromNow = 7): string {
  let dt = DateTime.now().plus({ days: daysFromNow });
  // ensure weekday Mon-Fri (1..5)
  while (dt.weekday > 5) dt = dt.plus({ days: 1 });
  return dt.toFormat('yyyy-LL-dd');
}

// Helpers to derive numeric hours from HH:MM
const parseHM = (s: string): [number, number] => {
  const m = /^(\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) throw new Error('invalid HH:MM');
  return [Number(m[1]), Number(m[2])];
};

const mkCtx = (calendar: any) => {
  const [startH] = parseHM(baseBusiness.businessHours.start);
  const [endH] = parseHM(baseBusiness.businessHours.end);
  const lb = baseBusiness.businessHours.launchBreak;
  return {
    calendar,
    calendarId,
    startOfBusinessHours: startH,
    endOfBusinessHours: endH,
    booking: baseBusiness.booking,
    lunchBreak: lb ? (() => {
      const [sh, sm] = parseHM(lb.start);
      const [eh, em] = parseHM(lb.end);
      return { startHour: sh, startMinute: sm, endHour: eh, endMinute: em };
    })() : undefined,
  } as const;
};

const formatTimes = (dates: Date[]): string[] =>
  dates.map(d => DateTime.fromJSDate(d).setZone(ZONE).toFormat('HH:mm'));

async function callAvailability(
  durationMinutes: number,
  dayStart = nextAllowedWeekday(),
  busy?: Busy[],
) {
  const calendar = makeFakeCalendar(busy ? { [calendarId]: busy } : {});
  const ctx = mkCtx(calendar);
  const results = await computeNextAvailableSlots(ctx, {
    dayStart: DateTime.fromISO(dayStart, { zone: ZONE }),
    durationMinutes,
  });
  const formatted = [
    'Próximos horários disponíveis:',
    ...formatTimes(results).map(t => `timeStart: ${t}`),
  ].join('\n');
  return { formatted, times: formatTimes(results), results };
}

// Reusable checks for availability results
function assertSortedUnique(times: string[]) {
  const sorted = [...times].sort();
  assert.deepEqual(times, sorted, 'times should be sorted');
  assert.equal(new Set(times).size, times.length, 'no duplicate times');
}

function assertGridAlignment(times: string[], durationMinutes: number) {
  const step = lcm(baseBusiness.booking.slotSizeMinutes, durationMinutes);
  for (const t of times) {
    const [h, m] = parseHM(t);
    const diffMin = h * 60 + m - parseHM(baseBusiness.businessHours.start)[0] * 60;
    assert.equal(diffMin % step, 0, `time ${t} aligns to step ${step}`);
  }
}

function assertWithinBusiness(times: string[], durationMinutes: number) {
  const [startH] = parseHM(baseBusiness.businessHours.start);
  const [endH] = parseHM(baseBusiness.businessHours.end);
  const buffer = baseBusiness.booking.bufferMinutes;
  for (const t of times) {
    const [h, m] = parseHM(t);
    const startMin = h * 60 + m;
    const endMin = startMin + durationMinutes;
    assert(startMin - buffer >= startH * 60, `start ${t} respects start boundary with buffer`);
    assert(endMin + buffer <= endH * 60, `end ${t} respects end boundary with buffer`);
  }
}

function assertNoLunchOverlap(times: string[], durationMinutes: number) {
  const lb = baseBusiness.businessHours.launchBreak!;
  const [lbStartH, lbStartM] = parseHM(lb.start);
  const [lbEndH, lbEndM] = parseHM(lb.end);
  const lbStart = lbStartH * 60 + lbStartM;
  const lbEnd = lbEndH * 60 + lbEndM;
  const buffer = baseBusiness.booking.bufferMinutes;
  for (const t of times) {
    const [h, m] = parseHM(t);
    const startMin = h * 60 + m - buffer;
    const endMin = h * 60 + m + durationMinutes + buffer;
    const overlaps = !(endMin <= lbStart || startMin >= lbEnd);
    assert(!overlaps, `time ${t} should not overlap lunch with buffer`);
  }
}

test('availability: 60-minute service aligns to full hours and skips lunch and buffers', async () => {
  const { formatted, times } = await callAvailability(60);
  // Baseline specific points
  assert(times.includes('10:00'));
  assert(times.includes('14:00'));
  assert(!times.includes('09:00'));
  assert(!times.includes('13:00'));
  assert(!times.includes('17:00'));
  // DRY validations
  assertSortedUnique(times);
  assertGridAlignment(times, 60);
  assertWithinBusiness(times, 60);
  assertNoLunchOverlap(times, 60);
  // Keep formatted output path intact
  assert(formatted.startsWith('Próximos horários disponíveis'));
});

test('availability: 30-minute service aligns to half-hours and respects buffer', async () => {
  const { times } = await callAvailability(30);
  // Morning (first slot 09:30 due to buffer)
  assert(times.includes('09:30'));
  assert(times.includes('10:00'));
  assert(times.includes('10:30'));
  assert(times.includes('11:00'));
  // Afternoon (starts at 13:30 due to buffer)
  assert(times.includes('13:30'));
  assert(times.includes('14:00'));
  // DRY validations
  assertSortedUnique(times);
  assertGridAlignment(times, 30);
  assertWithinBusiness(times, 30);
  assertNoLunchOverlap(times, 30);
});

test('regression: 60-minute must not suggest 16:30 or 16:45', async () => {
  const { times } = await callAvailability(60);
  assert(!times.includes('16:30'));
  assert(!times.includes('16:45'));
});
