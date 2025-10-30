// Availability tests for proximos_horarios_disponiveis
//
// Key behaviors under test:
// - Event-only buffer: buffers expand existing events only (not day/lunch bounds)
// - Grid alignment: starts align to lcm(slotSize, duration)
// - Result cap: only the first LIMIT_TOOL_RESULTS sorted slots are returned
// - Business hours + lunch: slots must fit entirely within the window and not overlap lunch
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';

import { computeNextAvailableSlots } from '../src/langchain/calendar-tools/availability/core';
import { ZONE, LIMIT_TOOL_RESULTS } from '../src/langchain/calendar-tools/utils';
import { summarizeDaySlots } from '../src/langchain/calendar-tools/availability/presentation';
import { defaultBusinessHours, createNormalizedBusiness, businessTypePresets } from '../src/lib/data';
import { lcm } from '../src/langchain/calendar-tools/availability/free-slots';
import { normalizeAllowedWeekdays } from '../src/lib/weekdays';

// Minimal fake Calendar client duck-typed to googleapis calendar_v3.Calendar
// Pass a busyMap per calendarId to simulate freebusy results.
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
// Defaults: bufferMinutes = 0 (cleanup inside duration) and lunch 12:00–13:00
const baseBusiness = createNormalizedBusiness({
  name: 'Test Biz',
  businessType: businessTypePresets.salon.businessType,
  services: businessTypePresets.salon.services,
  businessHours: { ...defaultBusinessHours(), launchBreak: { start: '12:00', end: '13:00' } },
  booking: {
    slotSizeMinutes: 15,
    minNoticeMinutes: 60,
    maxAdvanceDays: 30, // default window is enough for tests
    bufferMinutes: 0,   // default policy: cleanup inside duration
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
    allowedWeekdays: normalizeAllowedWeekdays(baseBusiness.businessHours.days),
  } as const;
};

// Format JS Dates into HH:mm in business timezone for assertions
const formatTimes = (dates: Date[]): string[] =>
  dates.map(d => DateTime.fromJSDate(d).setZone(ZONE).toFormat('HH:mm'));

const fullHourSlots = ['09:00','10:00','11:00','13:00','14:00','15:00','16:00','17:00'];
const fullHalfHourSlots = [
  '09:00','09:30','10:00','10:30','11:00','11:30',
  '13:00','13:30','14:00','14:30','15:00','15:30',
  '16:00','16:30','17:00','17:30'
];

const expectSlots = (times: string[], expected: string[]) => {
  const truncated = expected.slice(0, LIMIT_TOOL_RESULTS);
  assert.deepEqual(times, truncated);
  assert(times.length <= LIMIT_TOOL_RESULTS, 'returned slots must respect LIMIT_TOOL_RESULTS');
};

const assertStartsWith = (times: string[], prefix: string[]) => {
  assert.deepEqual(times.slice(0, prefix.length), prefix);
};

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
  const dayLabel = DateTime.fromISO(dayStart, { zone: ZONE }).toFormat('dd/LL');
  const formatted = [
    `Próximos horários disponíveis em ${dayLabel}:`,
    ...formatTimes(results).map(t => `- ${t}`),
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

// Simple helpers used where relevant in event-present tests
const assertWithinBusiness = (times: string[], durationMinutes: number) => {
  const [startH] = parseHM(baseBusiness.businessHours.start);
  const [endH] = parseHM(baseBusiness.businessHours.end);
  for (const t of times) {
    const [h, m] = parseHM(t);
    const startMin = h * 60 + m;
    const endMin = startMin + durationMinutes;
    assert(startMin >= startH * 60, `start ${t} within business hours start`);
    assert(endMin <= endH * 60, `end ${t} within business hours end`);
  }
};

const assertNoLunchOverlap = (times: string[], durationMinutes: number) => {
  const lb = baseBusiness.businessHours.launchBreak!;
  const [lbStartH, lbStartM] = parseHM(lb.start);
  const [lbEndH, lbEndM] = parseHM(lb.end);
  const lbStart = lbStartH * 60 + lbStartM;
  const lbEnd = lbEndH * 60 + lbEndM;
  for (const t of times) {
    const [h, m] = parseHM(t);
    const startMin = h * 60 + m;
    const endMin = h * 60 + m + durationMinutes;
    const overlaps = !(endMin <= lbStart || startMin >= lbEnd);
    assert(!overlaps, `time ${t} should not overlap lunch`);
  }
};

// Build ISO strings in local business timezone. Assert non-null to satisfy TS.
const isoAt = (day: string, h: number, m = 0): string => {
  const out = DateTime
    .fromISO(`${day}T${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:00`, { zone: ZONE })
    .toISO();
  if (!out) throw new Error('Invalid ISO for test input');
  return out;
};

// Free day, 60 minutes:
// Expect the first 3 aligned starts before lunch: 09:00, 10:00, 11:00
test('availability: 60-minute service on free day returns first 3 aligned slots (event-only buffer)', async () => {
  const { formatted, times } = await callAvailability(60);
  expectSlots(times, fullHourSlots);
  assertStartsWith(times, ['09:00', '10:00', '11:00']);
  assertSortedUnique(times);
  assertGridAlignment(times, 60);
  assert(formatted.startsWith('Próximos horários disponíveis em'));
});

// Free day, 30 minutes:
// Expect the first 3 aligned starts starting at open: 09:00, 09:30, 10:00
test('availability: 30-minute service on free day returns first 3 aligned slots', async () => {
  const { times } = await callAvailability(30);
  expectSlots(times, fullHalfHourSlots);
  assertStartsWith(times, ['09:00', '09:30', '10:00']);
  assertSortedUnique(times);
  assertGridAlignment(times, 30);
});

// Single event 10:00–11:00 (no buffer default):
// Expect 09:00, 11:00, 13:00 as first three starts
test('availability: 60-minute with a 10:00 event returns earliest valid starts (first 3)', async () => {
  const day = nextAllowedWeekday();
  const busy: Busy[] = [
    { start: isoAt(day, 10, 0), end: isoAt(day, 11, 0) },
  ];
  const { times } = await callAvailability(60, day, busy);
  const expected = fullHourSlots.filter(t => t !== '10:00');
  expectSlots(times, expected);
  assertStartsWith(times, ['09:00', '11:00', '13:00']);
  assertSortedUnique(times);
  assertGridAlignment(times, 60);
  assertWithinBusiness(times, 60);
  assertNoLunchOverlap(times, 60);
});

// Two events squeezing morning so only 09:30 fits before the second:
// 08:00–09:25 and 10:05–18:00 → only 09:30 remains
test('availability: 30-minute with only one free slot between two events', async () => {
  const day = nextAllowedWeekday();
  const busy: Busy[] = [
    { start: isoAt(day, 8, 0), end: isoAt(day, 9, 25) },
    { start: isoAt(day, 10, 5), end: isoAt(day, 18, 0) },
  ];
  const { times } = await callAvailability(30, day, busy);
  assert.deepEqual(times, ['09:30']);
  assertGridAlignment(times, 30);
  assertWithinBusiness(times, 30);
});

test('regression: 60-minute must not suggest 16:30 or 16:45', async () => {
  const { times } = await callAvailability(60);
  assert(!times.includes('16:30'));
  assert(!times.includes('16:45'));
});

test('availability: single-day after-hours today rolls to next allowed weekday', async () => {
  // Freeze time to a weekday at 19:30 local (after endOfBusinessHours=18:00)
  const prevNow = Settings.now;
  try {
    // Choose a base weekday (Mon–Fri). If today is weekend, jump to next Monday.
    let base = DateTime.now().setZone(ZONE);
    if (base.weekday > 5) {
      base = base.plus({ days: 8 - base.weekday });
    }
    const fakeNow = base.set({ hour: 19, minute: 30, second: 0, millisecond: 0 });
    Settings.now = () => fakeNow.toMillis();

    const inputDay = fakeNow.startOf('day').toFormat('yyyy-LL-dd');
    const { times, results } = await callAvailability(60, inputDay);

    // Should roll to next allowed weekday and still return the earliest three morning slots
    expectSlots(times, fullHourSlots);
    assertStartsWith(times, ['09:00', '10:00', '11:00']);

  // Verify returned slots are not on the input day (results fall on another day)
  const inputDayDT = DateTime.fromISO(inputDay, { zone: ZONE }).startOf('day');
  const onDifferentDay = results.some(d => !DateTime.fromJSDate(d).hasSame(inputDayDT, 'day'));
  assert.equal(onDifferentDay, true, 'results should be on a different day than input');
  } finally {
    Settings.now = prevNow;
  }
});

// Weekend handling
function nextSaturday(daysFromNow = 1): string {
  let dt = DateTime.now().plus({ days: daysFromNow });
  while (dt.weekday !== 6) dt = dt.plus({ days: 1 });
  return dt.toFormat('yyyy-LL-dd');
}

function nextSpecificWeekday(targetWeekday: number, daysFromNow = 1): string {
  let dt = DateTime.now().plus({ days: daysFromNow });
  while (dt.weekday !== targetWeekday) dt = dt.plus({ days: 1 });
  return dt.toFormat('yyyy-LL-dd');
}
test('availability: single-day on weekend rolls to next allowed weekday (Mon–Fri)', async () => {
  const day = nextSaturday();
  const { times } = await callAvailability(60, day);
  expectSlots(times, fullHourSlots);
  assertStartsWith(times, ['09:00', '10:00', '11:00']);
});

async function callAvailabilityRange(
  durationMinutes: number,
  dayStartISO: string,
  dayEndISO: string,
  busy?: Busy[],
) {
  const calendar = makeFakeCalendar(busy ? { [calendarId]: busy } : {});
  const ctx = mkCtx(calendar);
  const results = await computeNextAvailableSlots(ctx, {
    dayStart: DateTime.fromISO(dayStartISO, { zone: ZONE }),
    dayEnd: DateTime.fromISO(dayEndISO, { zone: ZONE }),
    durationMinutes,
  });
  return formatTimes(results);
}

test('availability: multi-day range skips weekend and returns Monday slots', async () => {
  // Start on Saturday, end on next Monday; expect first three Monday slots
  const sat = nextSaturday();
  const mon = DateTime.fromISO(sat, { zone: ZONE }).plus({ days: 2 }).toFormat('yyyy-LL-dd');
  const times = await callAvailabilityRange(60, sat, mon);
  expectSlots(times, fullHourSlots);
  assertStartsWith(times, ['09:00', '10:00', '11:00']);
});


test('availability window: morning busy yields afternoon slots starting 14:00', async () => {
  const day = nextAllowedWeekday();
  const busy: Busy[] = [
    { start: isoAt(day, 9, 0), end: isoAt(day, 14, 0) },
  ];
  const { times } = await callAvailability(30, day, busy);
  const expected = ['14:00','14:30','15:00','15:30','16:00','16:30','17:00','17:30'];
  expectSlots(times, expected);
  assertStartsWith(times, ['14:00', '14:30', '15:00']);
  for (const t of times) {
    const [h] = t.split(':').map(Number);
    assert(h >= 14);
  }
});

test('availability window: morning blocked returns 13:00, 13:30, 14:00', async () => {
  const day = nextAllowedWeekday();
  const busy: Busy[] = [
    { start: isoAt(day, 9, 0), end: isoAt(day, 13, 0) },
  ];
  const { times } = await callAvailability(30, day, busy);
  const expected = ['13:00','13:30','14:00','14:30','15:00','15:30','16:00','16:30','17:00','17:30'];
  expectSlots(times, expected);
  assertStartsWith(times, ['13:00', '13:30', '14:00']);
  for (const t of times) {
    const [h] = t.split(':').map(Number);
    assert(h >= 13);
  }
});

test('availability range: fully booked day advances to next allowed day', async () => {
  const tuesday = nextSpecificWeekday(2); // Tuesday (1=Mon, 2=Tue, ...)
  const wednesday = DateTime.fromISO(tuesday, { zone: ZONE }).plus({ days: 1 }).toFormat('yyyy-LL-dd');
  const busy: Busy[] = [
    { start: isoAt(tuesday, 9, 0), end: isoAt(tuesday, 18, 0) },
  ];
  const times = await callAvailabilityRange(60, tuesday, wednesday, busy);
  expectSlots(times, fullHourSlots);
  assertStartsWith(times, ['09:00', '10:00', '11:00']);
});

test('summarizeDaySlots: contiguous coverage marks day as free', () => {
  const base = DateTime.fromISO('2025-01-01T09:00:00', { zone: ZONE });
  const slots = Array.from({ length: 9 }, (_, idx) => base.plus({ hours: idx }));
  const descriptor = summarizeDaySlots(slots, 60, 9, 18, 10);
  assert.equal(descriptor, 'dia livre');
});

test('summarizeDaySlots: partial availability returns preview with ellipsis', () => {
  const base = DateTime.fromISO('2025-01-01T09:00:00', { zone: ZONE });
  const slots = [
    base,
    base.plus({ hours: 1 }),
    base.plus({ hours: 3 }),
    base.plus({ hours: 5 }),
  ];
  const descriptor = summarizeDaySlots(slots, 60, 9, 18, 10);
  assert.equal(descriptor, '09:00, 10:00, 12:00...');
});

test('multi-day formatting groups slots per day with summaries', async () => {
  const monday = nextSpecificWeekday(1);
  const tuesday = DateTime.fromISO(monday, { zone: ZONE }).plus({ days: 1 }).toFormat('yyyy-LL-dd');
  const busy: Busy[] = [
    { start: isoAt(monday, 9, 30), end: isoAt(monday, 18, 0) },
  ];
  const calendar = makeFakeCalendar({ [calendarId]: busy });
  const ctx = mkCtx(calendar);
  const results = await computeNextAvailableSlots(ctx, {
    dayStart: DateTime.fromISO(monday, { zone: ZONE }),
    dayEnd: DateTime.fromISO(tuesday, { zone: ZONE }),
    durationMinutes: 30,
  });

  const slots = results.map((d) => DateTime.fromJSDate(d).setZone(ZONE));
  const grouped: Record<string, DateTime[]> = slots.reduce((acc, slot) => {
    const key = slot.toISODate();
    (acc[key] ??= []).push(slot);
    return acc;
  }, {} as Record<string, DateTime[]>);
  const keys = Object.keys(grouped).sort();

  assert.equal(keys.length >= 2, true, 'should cover at least two days');

  const headerLine = `Próximos horários disponíveis no período (até ${LIMIT_TOOL_RESULTS} mostrados):`;
  const lines = keys.map((key) => {
    const label = DateTime.fromISO(key, { zone: ZONE }).setLocale('pt-BR').toFormat('dd/LL');
    const descriptor = summarizeDaySlots(grouped[key], 30, ctx.startOfBusinessHours, ctx.endOfBusinessHours, LIMIT_TOOL_RESULTS);
    return `- ${label} ${descriptor}`;
  });

  const output = [headerLine, ...lines].join('\n');
  assert(output.startsWith('Próximos horários disponíveis no período'));
  const mondayLabel = DateTime.fromISO(monday, { zone: ZONE }).setLocale('pt-BR').toFormat('dd/LL');
  const tuesdayLabel = DateTime.fromISO(tuesday, { zone: ZONE }).setLocale('pt-BR').toFormat('dd/LL');
  assert(lines.some(line => line === `- ${mondayLabel} 09:00`));
  assert(lines.some(line => line.includes(`${tuesdayLabel} 09:00`)));
});
