import { DateTime } from "luxon";
import type { AgentConfig } from "../../lib/types";
import { type calendar_v3 } from "googleapis";
import { getGoogleCalendarClient } from "@routes/google-oauth";
import { logger } from "logger";
import type { Service } from "../../lib/types";
import { normalizeAllowedWeekdays } from "../../lib/weekdays";

// Single source of truth for local business timezone (configurable for deployments)
export const ZONE = process.env.BUSINESS_TIMEZONE ?? "America/Sao_Paulo";

// Configurable limit for tool results (availability slots and listings)
export const LIMIT_TOOL_RESULTS = (() => {
  const n = Number(process.env.LIMIT_TOOL_RESULTS ?? 25);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 25;
})();

// Resolver registry to fetch AgentConfig by id without importing server modules
let resolveAgentConfig: ((id: string) => AgentConfig | undefined) | null = null;
export function registerAgentConfigResolver(fn: (id: string) => AgentConfig | undefined) {
  resolveAgentConfig = fn;
}

export const parseIsoDateTimeString = (input: string): DateTime => {
  const dt = DateTime.fromISO(input.trim(), { zone: ZONE });
  if (!dt.isValid) throw new Error(`ISO 8601 string Inválida!: "${input}"`);
  // Keep as DateTime in business timezone; convert to UTC only at API boundaries
  return dt;
};

// Parse a YYYY-MM-DD date, keep only the date component, and re-emit as YYYY-MM-DD.
export const parseDateLikeString = (input: string): DateTime => {
  const trimmed = input.trim();
  // Strict YYYY-MM-DD validation via Luxon
  const dt = DateTime.fromISO(trimmed, { zone: ZONE });
  if (!dt.isValid || !( /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ))
    throw new Error(`Date string Inválida!: "${input}"`);
  return dt;
};


// --- Tool: List Events ----
// Helper to format a Google Calendar event (without timezone suffixes)
const compactDateTime = (s?: string | null): string => {
    if (!s) return "?";
    // Keep date-only values (YYYY-MM-DD) as-is
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    // Extract YYYY-MM-DD and HH:MM:SS, drop fractional seconds and timezone
    const m = s.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/);
    if (m) return `${m[1]}T${m[2]}`;
    return s; // fallback when format is unexpected
};

// Formats an event for a specific viewer (customer). When the event does not
// belong to the viewer (checked via extendedProperties.private.costumer_id),
// the summary is masked to protect privacy.
export function formatEventForViewer(
  event: calendar_v3.Schema$Event,
  viewerCustomerId: string,
): string {
  const owner = event.extendedProperties?.private?.["customer_id"] as string | undefined;
  const maskedSummary = owner && owner === viewerCustomerId
    ? (event.summary || "(no title)")
    : "informação-privada";
  const start = compactDateTime(event.start?.dateTime || event.start?.date);
  const end = compactDateTime(event.end?.dateTime || event.end?.date);
  return `- ${maskedSummary} - ID - ${event.id} - (${start} → ${end})`;
}

// DRY helper to resolve Google Calendar client + selected calendar + caller id
export function resolveToolContext(config: any):
    | { calendar: calendar_v3.Calendar; calendarId: string; customerId: string; startOfBusinessHours: number; endOfBusinessHours: number; booking: { slotSizeMinutes: number; minNoticeMinutes: number; maxAdvanceDays: number; bufferMinutes: number }; lunchBreak?: { startHour: number; startMinute: number; endHour: number; endMinute: number }; allowedWeekdays: Set<number>; services: Service[] }
    | { error: string } {
    const agentConfigId = config.context?.agent_config_id as string | undefined;
    if (!agentConfigId) {
        return { error: "Nenhum agent_config_id no contexto. Registre o agente novamente." };
    }
    if (!resolveAgentConfig) {
        return { error: "Resolver de AgentConfig não configurado no servidor." };
    }
    const customerId = config.context?.customer_id as string | undefined;
    if (!customerId || !customerId.trim()) {
        return { error: "Nenhum customer_id no contexto. Informe o cliente chamador." };
    }
    const cfg = resolveAgentConfig(agentConfigId);
    if (!cfg) {
        return { error: "Configuração do agente não encontrada. Registre o agente novamente." };
    }
    const owner_id = cfg.owner_id;
    const calendarId = cfg.business?.integrations?.googleCalendar?.calendarId as string | undefined;
    if (!calendarId) {
        return { error: "Nenhum calendário selecionado. Utilize o cliente para escolher um calendário." };
    }
    try {
        const calendar = getGoogleCalendarClient(owner_id);
        // derive business hours from config (HH:MM -> hour numbers)
        const startStr = cfg.business?.businessHours?.start ?? "09:00";
        const endStr = cfg.business?.businessHours?.end ?? "18:00";
        const parseHour = (s: string): number => {
          const m = /^(\d{2}):(\d{2})$/.exec(s.trim());
          if (!m) return 9;
          const h = Number(m[1]);
          return Number.isFinite(h) ? h : 9;
        };
        const startOfBusinessHours = parseHour(startStr);
        const endOfBusinessHours = parseHour(endStr);
        // parse optional lunch break
        const lb = cfg.business?.businessHours?.launchBreak;
        const parseHM = (s: string): [number, number] | null => {
          const m = /^(\d{2}):(\d{2})$/.exec(s.trim());
          if (!m) return null;
          const h = Number(m[1]);
          const min = Number(m[2]);
          if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
          return [h, min];
        };
        const lunchBreak = lb ? (() => {
          const sh = parseHM(lb.start);
          const eh = parseHM(lb.end);
          if (!sh || !eh) return undefined;
          return { startHour: sh[0], startMinute: sh[1], endHour: eh[0], endMinute: eh[1] };
        })() : undefined;
        const booking = {
          slotSizeMinutes: Number(cfg.business?.booking?.slotSizeMinutes ?? 15),
          minNoticeMinutes: Number(cfg.business?.booking?.minNoticeMinutes ?? 60),
          maxAdvanceDays: Number(cfg.business?.booking?.maxAdvanceDays ?? 90),
          bufferMinutes: Number(cfg.business?.booking?.bufferMinutes ?? 0),
        };
        const allowedWeekdays = normalizeAllowedWeekdays(cfg.business?.businessHours?.days as unknown as string[]);
        const services = (cfg.business?.services ?? []) as Service[];
        return { calendar, calendarId, customerId, startOfBusinessHours, endOfBusinessHours, booking, lunchBreak, allowedWeekdays, services };
    } catch (error) {
        logger.error(`Falha ao obter calendar, business hours: ${(error as Error).message}`, {
        error,
        agentConfigId,
        });
        throw new Error(`Falha ao obter calendar ou business hours. ${(error as Error).message}`);
    }
}

// Verify the event belongs to the caller (via private extendedProperties.customer_id)
// Returns true when ownership matches, otherwise a localized error string.
export async function assertEventOwnership(
  calendar: calendar_v3.Calendar,
  calendarId: string,
  eventId: string,
  customerId: string,
): Promise<true | string> {
  try {
    const ev = await calendar.events.get({ calendarId, eventId });
    const ownerProp = ev.data.extendedProperties?.private?.["customer_id"] as string | undefined;
    if (!ownerProp || ownerProp !== customerId) {
      return "Operação negada: Este agendamento não pode ser cancelado por este telefone/cliente.";
    }
    return true;
  } catch (e) {
    return "Agendamento com ID " + eventId + " não encontrado.";
  }
}
