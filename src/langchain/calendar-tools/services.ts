// Service resolution helpers: normalize input, find service by name,
// and propose alternatives when no exact match is found.

import type { Service } from "../../lib/types";

const normalize = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ");

export type ResolvedService = { id?: string; name: string; duration: number };

export function resolveServiceByName(
  services: Service[] | undefined,
  input: string,
): { service: ResolvedService } | { error: string; suggestions?: string[] } {
  const list = Array.isArray(services) ? services.filter(s => s && s.name && s.duration) : [];
  if (list.length === 0) {
    return { error: "Nenhum serviço configurado para este negócio." };
  }

  const needle = normalize(input);
  if (!needle) {
    return { error: "Nome do serviço é obrigatório." };
  }

  // Exact (normalized) match first
  const exact = list.find(s => normalize(s.name) === needle);
  if (exact) {
    return { service: { id: exact.id, name: exact.name, duration: Number(exact.duration) } };
  }

  // Starts-with suggestions
  const starts = list.filter(s => normalize(s.name).startsWith(needle));
  if (starts.length === 1) {
    const s = starts[0];
    return { service: { id: s.id, name: s.name, duration: Number(s.duration) } };
  }

  if (starts.length > 1) {
    return { error: `Serviço \"${input}\" não encontrado.`, suggestions: starts.slice(0, 3).map(s => s.name) };
  }

  // Contains as a last resort
  const contains = list.filter(s => normalize(s.name).includes(needle));
  if (contains.length === 1) {
    const s = contains[0];
    return { service: { id: s.id, name: s.name, duration: Number(s.duration) } };
  }
  if (contains.length > 1) {
    return { error: `Serviço \"${input}\" não encontrado.`, suggestions: contains.slice(0, 3).map(s => s.name) };
  }

  // Fallback: top 3 services to guide the agent
  return { error: `Serviço \"${input}\" não encontrado.`, suggestions: list.slice(0, 3).map(s => s.name) };
}

