import nunjucks from "nunjucks";
import path from "node:path";
import { existsSync } from "node:fs";
import { DateTime } from "luxon";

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

export type PromptData = {
  business_name: string;
  business_type: string;
  business_hours: string[];
  services: string[];
};

export function renderSystemPrompt(data: PromptData): string {
  const slug = slugify(data.business_type);
  const candidate = path.join(PROMPTS_DIR, `${slug}.njk`);
  const templateName = existsSync(candidate) ? `${slug}.njk` : "default.njk";
  // only the date is relevant for scheduling, this must be updated daily
  const now = DateTime.now().setLocale("pt-BR").toLocaleString(DateTime.DATE_FULL);
  return env.render(templateName, { ...data, now });
}

