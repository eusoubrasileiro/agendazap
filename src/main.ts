import "dotenv/config";

import cors from "cors";
import express from "express";

import { registerAgentRoutes } from "./routes/agent";
import { registerGoogleOAuthRoutes } from "./routes/google-oauth";
import { logger } from "./logger";

export interface AgentConfig {
  systemPrompt: string;
  client_id: string;
  agent_id: string;
  business_type: string;
  business_name: string;
  business_hours: string[];
  services: string[];
  calendarId?: string;
  calendarName?: string;
  calendarPrimary?: boolean;
  googleUserId?: string;
}

// In-memory storage for agent configurations keyed by thread_id (${client_id}-${agent_id})
export const agentConfigs = new Map<string, AgentConfig>();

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
  console.log(`Express server running on port ${port}`);
  console.log(`Register agent: POST ${BASE_URL}:${port}/api/agent/register`);
  console.log(`Chat with agent: POST ${BASE_URL}:${port}/api/agent/chat`);
  console.log(`Google OAuth start: GET ${BASE_URL}:${port}/api/google/connect`);
  console.log(`Google OAuth callback: GET ${BASE_URL}:${port}/api/google/callback`);
});

server.on("error", (error) => {
  logger.error(`Failed to start server: ${(error as Error).message}`, { error });
  process.exitCode = 1;
});

const shutdown = (signal: NodeJS.Signals) => {
  console.log(`Received ${signal}. Shutting down gracefully.`);
  server.close(() => process.exit(0));
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
