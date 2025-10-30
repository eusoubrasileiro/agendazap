import { DateTime } from "luxon";

// ISO weekday: 1=Mon .. 7=Sun
export type ISOWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

const strip = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .normalize("NFD")
    // Remove diacritics
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\./g, "");

const map: Record<string, ISOWeekday> = {
  // Português (pt-BR), com e sem acento (normalizado por strip)
  seg: 1, segunda: 1, "segunda-feira": 1,
  ter: 2, terca: 2, "terca-feira": 2,
  qua: 3, quarta: 3, "quarta-feira": 3,
  qui: 4, quinta: 4, "quinta-feira": 4,
  sex: 5, sexta: 5, "sexta-feira": 5,
  sab: 6, sabado: 6, 
  dom: 7, domingo: 7,
};

export function toISOWeekday(input: string): ISOWeekday | null {
  const s = strip(input);
  if (/^[1-7]$/.test(s)) return Number(s) as ISOWeekday;
  return map[s] ?? null;
}

// Convert UI-provided weekday strings to a canonical numeric Set (1..7).
// Fallback to Mon–Fri when empty or invalid.
export function normalizeAllowedWeekdays(days?: string[] | null): Set<ISOWeekday> {
  const out = new Set<ISOWeekday>();
  for (const d of days ?? []) {
    if (typeof d !== "string") continue;
    const n = toISOWeekday(d);
    if (n) out.add(n);
  }
  if (out.size === 0) {
    // Default business days Mon–Fri
    out.add(1); out.add(2); out.add(3); out.add(4); out.add(5);
  }
  return out;
}

export function isAllowedWeekday(dt: DateTime, allowed: Set<number>): boolean {
  return allowed.has(dt.weekday as ISOWeekday);
}
