import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { logger } from "../logger";

const AGENTS_FILE = path.resolve(process.cwd(), "server-agents.json");

export type SerializableAgentConfig = Record<string, any>;

export function loadAgentConfigsFromDisk(map: Map<string, any>) {
  try {
    if (!existsSync(AGENTS_FILE)) return;
    const raw = readFileSync(AGENTS_FILE, "utf-8");
    if (!raw.trim()) return;
    const data = JSON.parse(raw) as Record<string, SerializableAgentConfig>;
    for (const [agent_config_id, cfg] of Object.entries(data)) {
      map.set(agent_config_id, cfg);
    }
  } catch (error) {
    logger.error(`Failed to load agent configs: ${(error as Error).message}`, { error });
  }
}

export function persistAgentConfigsToDisk(map: Map<string, any>) {
  try {
    const out: Record<string, SerializableAgentConfig> = {};
    for (const [threadId, cfg] of map.entries()) {
      out[threadId] = cfg as SerializableAgentConfig;
    }
    writeFileSync(AGENTS_FILE, JSON.stringify(out, null, 2) + "\n", "utf-8");
  } catch (error) {
    logger.error(`Failed to persist agent configs: ${(error as Error).message}`, { error });
  }
}
