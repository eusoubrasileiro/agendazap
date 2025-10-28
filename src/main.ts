import "dotenv/config";

import cors from "cors";
import express from "express";

import { registerAgentRoutes } from "./routes/agent";
import { registerGoogleOAuthRoutes } from "./routes/google-oauth";
import { logger } from "./logger";
import { loadAgentConfigsFromDisk } from "./storage/agents";
import { loadTokenUsageFromDisk } from "./langchain/token-costs";
import { registerAgentConfigResolver } from "./langchain/calendar-tools/main";
import type { Business } from "./lib/types";

export interface AgentConfig {
  owner_id: string;         // Business owner (used for Google OAuth linkage)
  business: Business;       // Structured business config
}

// In-memory storage for agent configurations keyed by agent_config_id (${owner_id}:${agent_id})
export const agentConfigs = new Map<string, AgentConfig>();

// Load persisted agent configurations from disk (dev store)
loadAgentConfigsFromDisk(agentConfigs);
// Load token usage totals (dev store)
loadTokenUsageFromDisk();

// Provide a resolver to tools so they can fetch AgentConfig by id
// avoid circular dependency by using the resolver registration function
registerAgentConfigResolver((id) => agentConfigs.get(id));

// Initialize Express app
export const app = express();

const BASE_URL = process.env.BASE_URL || "http://localhost";

// CORS configuration for frontend
app.use(cors({
  origin: BASE_URL ? BASE_URL : `http://localhost:${process.env.FRONTEND_PORT ?? '3001'}`,
  credentials: true,
}));

app.use(express.json());

// Simple root/health endpoint so tunnels and monitors have something to hit
app.get("/", (_req, res) => {
  res.status(200).json({
    status: "ok",
    message: "LangGraph agent backend running",
  });
});

// Register routes
registerAgentRoutes(app, agentConfigs);
registerGoogleOAuthRoutes(app);

const port = Number(process.env.BACKEND_PORT ?? 3000);

export const server = app.listen(port, () => {
  const lines = [
    `Express server running on ${BASE_URL}:${port}`,
    `Register agent: POST ${BASE_URL}:${port}/api/agent/register (owner_id, agent_id, business)` ,
    `Chat with agent: POST ${BASE_URL}:${port}/api/agent/chat (agent_config_id, customer_id, message)`,
    `Set agent calendar: POST ${BASE_URL}:${port}/api/agent/calendar (agent_config_id, calendar_id)` ,
    `Token costs summary: GET ${BASE_URL}:${port}/api/agent/token-costs?thread_id=<id>`,
    `Google OAuth start: GET ${BASE_URL}:${port}/api/google/connect?owner_id=<id>`,
    `Google OAuth callback: GET ${BASE_URL}:${port}/api/google/callback`,
    `List calendars: GET ${BASE_URL}:${port}/api/google/calendar/list?owner_id=<id>`,
    `Health: GET ${BASE_URL}:${port}/`,
  ];
  lines.forEach((l) => {
    logger.info(l);
    console.log(l);
  });
});

server.on("error", (error) => {
  logger.error(`Failed to start server: ${(error as Error).message}`, { error });
  process.exitCode = 1;
});

const shutdown = (signal: NodeJS.Signals) => {
  logger.info(`Received ${signal}. Shutting down gracefully.`);
  server.close(() => process.exit(0));
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
