// Greedy Interval Scheduling - earliest first - Classical in Computer Science
// the key for the algorithm 
// https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query 

export type Interval = { start: Date; end: Date; };
export const toDate = (s: string) => new Date(s);

// Arredonda para cima até múltiplo do passo (em minutos)
export function ceilToStep(date: Date, stepMin: number) {
  const ms = stepMin * 60_000;
  return new Date(Math.ceil(date.getTime() / ms) * ms);
}

// Une intervalos ocupados sobrepostos/contíguos
export function mergeBusy(busy: Interval[]): Interval[] {
  if (busy.length === 0) return [];
  busy.sort((a,b) => a.start.getTime() - b.start.getTime());
  const out: Interval[] = [busy[0]];
  for (let i = 1; i < busy.length; i++) {
    const last = out[out.length - 1];
    if (busy[i].start <= last.end) {
      last.end = new Date(Math.max(last.end.getTime(), busy[i].end.getTime()));
    } else {
      out.push(busy[i]);
    }
  }
  return out;
}

// Converte ocupados -> livres dentro do dia
export function invertToFree(busy: Interval[], day: Interval): Interval[] {
  const out: Interval[] = [];
  let cursor = day.start;
  for (const b of busy) {
    if (b.start > cursor) out.push({ start: cursor, end: b.start });
    if (b.end > cursor) cursor = b.end;
  }
  if (cursor < day.end) out.push({ start: cursor, end: day.end });
  return out;
}