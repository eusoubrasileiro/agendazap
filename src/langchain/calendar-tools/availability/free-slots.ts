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

// Math helpers for mixed grids (duration vs slot size)
export function gcd(a: number, b: number): number {
  a = Math.abs(a); b = Math.abs(b);
  while (b) { const t = b; b = a % b; a = t; }
  return a || 1;
}
export function lcm(a: number, b: number): number {
  return Math.abs(a * b) / gcd(a, b);
}

// Align forward to the next tick relative to an anchor
export function alignForward(date: Date, stepMin: number, anchor: Date): Date {
  const ms = stepMin * 60_000;
  const offset = date.getTime() - anchor.getTime();
  const steps = Math.ceil(offset / ms);
  return new Date(anchor.getTime() + steps * ms);
}

// Subtracts a list of blocked intervals (e.g., lunch breaks) from free intervals
export function subtractIntervals(free: Interval[], blocks: Interval[]): Interval[] {
  if (free.length === 0 || blocks.length === 0) return free;
  const sortedBlocks = [...blocks].sort((a, b) => a.start.getTime() - b.start.getTime());
  const result: Interval[] = [];
  for (const f of free) {
    let cursor = f.start;
    for (const b of sortedBlocks) {
      if (b.end <= f.start) continue;           // block entirely before free
      if (b.start >= f.end) break;              // block entirely after free
      // overlap exists
      if (b.start > cursor) {
        result.push({ start: cursor, end: new Date(Math.min(b.start.getTime(), f.end.getTime())) });
      }
      if (b.end > cursor) {
        cursor = new Date(Math.max(b.end.getTime(), cursor.getTime()));
      }
      if (cursor >= f.end) break;               // fully consumed
    }
    if (cursor < f.end) {
      result.push({ start: cursor, end: f.end });
    }
  }
  return result.filter(iv => iv.end > iv.start);
}
