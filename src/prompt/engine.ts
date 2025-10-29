import nunjucks from "nunjucks";
import path from "node:path";
import { existsSync } from "node:fs";
import { DateTime } from "luxon";
import type { Business } from "../lib/types";

const PROMPTS_DIR = path.resolve(process.cwd(), "prompts");

// Create a simple Nunjucks environment rooted at src/prompts
const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(PROMPTS_DIR), {
  noCache: process.env.NODE_ENV !== "production",
  autoescape: false, // rendering plain text prompts, not HTML
});

function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

export function renderSystemPrompt(business: Business): string {
  const slug = slugify(business.businessType);
  const candidate = path.join(PROMPTS_DIR, `${slug}.njk`);
  const templateName = existsSync(candidate) ? `${slug}.njk` : "default.njk";
  // only the date is relevant for scheduling, this must be updated daily
  const now = DateTime.now()
    .setLocale("pt-BR")
    .toLocaleString({ ...DateTime.DATE_FULL, weekday: "long" });
  // Map Business to template variables expected by njk files
  const business_hours = (() => {
    const hours = business.businessHours;
    const days = Array.isArray(hours.days) ? hours.days.join(", ") : String(hours.days ?? "");
    const base = `Dias: ${days} | Horário: ${hours.start}–${hours.end}`;
    const lb = hours.launchBreak ? ` | Intervalo: ${hours.launchBreak.start}–${hours.launchBreak.end}` : "";
    return [base + lb];
  })();
  const services = (business.services ?? []).map((s) =>
    [s.name, s.duration ? `(${s.duration} minutos` : undefined, s.price != null ? `R$${s.price})` : s.duration ? ")" : undefined]
      .filter(Boolean)
      .join(" ")
  );
  return env.render(templateName, {
    business_name: business.name,
    business_type: business.businessType,
    business_hours,
    services,
    now,
  });
}
