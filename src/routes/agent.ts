import type { Express } from "express";
import { HumanMessage, AIMessage, BaseMessage } from "@langchain/core/messages";

import { agent } from "@langchain/agent";
import { logger } from "logger";
import type { AgentConfig, Business } from "../lib/types";
import { createNormalizedBusiness } from "../lib/data";
import { renderSystemPrompt } from "../prompt/engine";
import { persistAgentConfigsToDisk } from "../storage/agents";
import { config as appConfig } from "../langchain/setup";
import { calculateSummaryAndCosts, addUsageFromMessages } from "@langchain/token-costs";

export function registerAgentRoutes(
  app: Express,
  agentConfigs: Map<string, AgentConfig>
) {
  // Route 1: Register Agent Configuration
  app.post("/api/agent/register", async (req, res) => {
    try {
      let { owner_id, agent_id, business: businessInput } = req.body ?? {};

      // Validation
      if (!owner_id || typeof owner_id !== "string" || owner_id.trim() === "") {
        return res.status(400).json({ error: "owner_id is required" });
      }
      if (!agent_id || typeof agent_id !== "string" || agent_id.trim() === "") {
        return res.status(400).json({ error: "agent_id is required" });
      }
      // New structured shape: body.business (required)
      let business: Business | undefined;
      const agent_config_id = `${owner_id}:${agent_id}`;
      // Validate + normalize via Zod helper
      try {
        business = createNormalizedBusiness(businessInput as Partial<Business>, agent_config_id);
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }

      // Store configuration - to replace with postgres in future
      agentConfigs.set(agent_config_id, {
        owner_id,
        business,
      });
      // persist dev store
      persistAgentConfigsToDisk(agentConfigs);

      res.status(201).json({ success: true, agent_config_id, message: "Agent configuration created successfully" });
    } catch (error: any) {
      logger.error(`Failed to register agent: ${error.message}`, { error: error.stack });
      res.status(500).json({
        error: "Internal server error",
        details: error.message,
      });
    }
  });

  // Route 2: Chat with Agent
  app.post("/api/agent/chat", async (req, res) => {
    try {
      const { agent_config_id, customer_id, message } = req.body;

      // Validation
      if (!agent_config_id || typeof agent_config_id !== "string" || agent_config_id.trim() === "") {
        return res.status(400).json({ error: "agent_config_id is required" });
      }
      if (!customer_id || typeof customer_id !== "string" || customer_id.trim() === "") {
        return res.status(400).json({ error: "customer_id is required" });
      }
      if (!message || typeof message !== "string" || message.trim() === "") {
        return res.status(400).json({ error: "message is required" });
      }
      // Look up agent configuration
      const config = agentConfigs.get(agent_config_id);
      if (!config) {
        return res.status(404).json({
          error: "Agent configuration not found. Register agent first using /api/agent/register",
        });
      }
      const { owner_id } = config;
      const calendarId = config.business?.integrations?.googleCalendar?.calendarId;

      // If the agent thread has not been linked to a Google user or calendar yet,
      // return an informative error so clients can guide the user to finish setup.
      if (!owner_id) {
        return res.status(409).json({
          error: "Agent not linked to an owner (Google account)",
          action: "Run calendar selection after OAuth",
          hint: "Call POST /api/agent/calendar with { agent_config_id, owner_id, calendar_id }",
        });
      }
      if (!calendarId) {
        return res.status(409).json({
          error: "No calendar selected for this agent",
          action: "Select a calendar",
          hint: "Call POST /api/agent/calendar with { agent_config_id, owner_id, calendar_id }",
        });
      }

      // Re-render system prompt at call time so date stays fresh
      const biz = config.business as Business;
      const freshSystemPrompt = renderSystemPrompt(biz);

      // Build per-customer conversation thread id
      const thread_id = `${agent_config_id}:${customer_id}`;

      // Invoke agent with the fresh system prompt
      const agentState = await agent.invoke(
        { messages: [new HumanMessage(message)] },
        {
          context: { systemPrompt: freshSystemPrompt, agent_config_id, customer_id: String(customer_id) },
          configurable: { thread_id: thread_id },
        },
      );
      // Accumulate token usage from the live agent state where usage metadata exists
      try {
        addUsageFromMessages(thread_id, agentState.messages);
      } catch (e) {
        logger.warn("Failed to record token usage from agent state", { error: e });
      }
      // Extract last message content
      const lastMessage = agentState.messages[agentState.messages.length - 1];
      const responseContent = AIMessage.isInstance(lastMessage) ? lastMessage.content : "";
      // Return response
      res.status(200).json({ success: true, agent_config_id, thread_id: thread_id, response: responseContent });
    } catch (error: any) {
      logger.error(`Failed to process message: ${error.message}`, {
        error: error.stack,
        agent_config_id: req.body.agent_config_id,
        customer_id: req.body.customer_id,
      });
      res.status(500).json({
        error: "Failed to process message",
        details: error.message,
      });
    }
  });

  app.post("/api/agent/calendar", async (req, res) => {
    try {
      const { agent_config_id, calendar_id, calendar_name, owner_id } = req.body ?? {};

      if (!agent_config_id || typeof agent_config_id !== "string" || agent_config_id.trim() === "") {
        return res.status(400).json({ error: "agent_config_id is required" });
      }
      if (!calendar_id || typeof calendar_id !== "string" || calendar_id.trim() === "") {
        return res.status(400).json({ error: "calendar_id is required" });
      }

      const existing = agentConfigs.get(agent_config_id);
      if (!existing) {
        return res.status(404).json({ error: "Agent configuration not found" });
      }

      const calendarId = calendar_id.trim();
      const calendarName = typeof calendar_name === "string" ? calendar_name.trim() || undefined : undefined;

      const updated: AgentConfig = {
        ...existing,
        owner_id: typeof owner_id === "string" && owner_id.trim() !== "" ? owner_id.trim() : existing.owner_id,
        business: {
          ...existing.business,
          integrations: {
            ...existing.business.integrations,
            googleCalendar: {
              ...(existing.business.integrations?.googleCalendar ?? { connected: false }),
              connected: true,
              calendarId,
              calendarName: calendarName ?? existing.business.integrations?.googleCalendar?.calendarName,
            },
          },
        },
      };

      agentConfigs.set(agent_config_id, updated);
      persistAgentConfigsToDisk(agentConfigs);
      res.status(200).json({ success: true });
    } catch (error: any) {
      logger.error(`Failed to update calendar selection: ${error.message}`, {
        error: error.stack,
        agent_config_id: req.body?.agent_config_id,
      });
      res.status(500).json({ error: "Failed to update calendar selection" });
    }
  });

  // Route 5: Get selected calendar for an agent config (for CLI display)
  app.get("/api/agent/calendar/selected", async (req, res) => {
    try {
      const agent_config_id = String(req.query.agent_config_id ?? "").trim();
      if (!agent_config_id) {
        return res.status(400).json({ error: "agent_config_id is required" });
      }
      const cfg = agentConfigs.get(agent_config_id);
      if (!cfg) {
        return res.status(404).json({ error: "Agent configuration not found" });
      }
      const gcal = cfg.business?.integrations?.googleCalendar;
      const out = {
        calendar_id: gcal?.calendarId ?? null,
        calendar_name: gcal?.calendarName ?? null,
        connected: Boolean(gcal?.connected),
      };
      return res.status(200).json(out);
    } catch (error: any) {
      logger.error(`Failed to read selected calendar: ${error.message}`, { error: error.stack });
      res.status(500).json({ error: "Failed to read selected calendar" });
    }
  });

  // Route 4: Token costs summary for a thread
  app.get("/api/agent/token-costs", async (req, res) => {
    try {
      const thread_id = String(req.query.thread_id ?? "").trim();
      if (!thread_id) {
        return res.status(400).json({ error: "thread_id is required" });
      }
      // Pull accumulated usage totals captured during live invocations
      const summary = calculateSummaryAndCosts(thread_id, appConfig.modelCosts);

      res.status(200).json({
        success: true,
        thread_id,
        totals: {
          input_tokens: summary.inputTokens,
          output_tokens: summary.outputTokens,
          cached_input_tokens: summary.cachedInputTokens,
          total_tokens: summary.totalTokens,
        },
        cost: {
          input: summary.inputCost,
          output: summary.outputCost,
          cached_input: summary.cachedInputCost,
          total: summary.totalCost,
          currency: "USD",
        },
        model_costs_per_1m: appConfig.modelCosts,
      });
    } catch (error: any) {
      logger.error(`Failed to compute token costs: ${error.message}`, {
        error: error.stack,
        thread_id: req.query?.thread_id,
      });
      res.status(500).json({ error: "Failed to compute token costs" });
    }
  });
}
