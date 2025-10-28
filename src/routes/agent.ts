import type { Express } from "express";
import { HumanMessage, AIMessage, BaseMessage } from "@langchain/core/messages";

import { agent } from "@langchain/agent";
import { logger } from "logger";
import type { AgentConfig } from "main";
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
      let {
        client_id,
        agent_id,
        business_type,
        business_name,
        business_hours,
        services,
      } = req.body;

      // Validation
      if (!client_id || typeof client_id !== "string" || client_id.trim() === "") {
        return res.status(400).json({ error: "client_id is required" });
      }
      if (!agent_id || typeof agent_id !== "string" || agent_id.trim() === "") {
        return res.status(400).json({ error: "agent_id is required" });
      }
      if (!business_type || typeof business_type !== "string" || business_type.trim() === "") {
        return res.status(400).json({ error: "business_type is required" });
      }
      if (!business_name || typeof business_name !== "string" || business_name.trim() === "") {
        return res.status(400).json({ error: "business_name is required" });
      }
      // Set default business_hours if not provided
      if (!business_hours) {
        business_hours = ["segunda à sexta feira das 9:00 às 18:00"];
      }
      if (!Array.isArray(business_hours)) {
        return res.status(400).json({ error: "business_hours must be an array" });
      }
      if (business_hours.length === 0) {
        return res.status(400).json({ error: "business_hours must contain at least one entry" });
      }
      if (!services) {
        return res.status(400).json({ error: "services is required" });
      }
      if (!Array.isArray(services)) {
        return res.status(400).json({ error: "services must be an array" });
      }
      if (services.length === 0) {
        return res.status(400).json({ error: "services must contain at least one service" });
      }

      // Generate thread_id
      const thread_id = `${client_id}-${agent_id}`;

      // Store configuration - to replace with postgres in future
      agentConfigs.set(thread_id, {
        client_id,
        agent_id,
        business_type,
        business_name,
        business_hours,
        services,
        calendarId: undefined,
        calendarName: undefined,
        calendarPrimary: undefined,
        userId: undefined,
      });
      // persist dev store
      persistAgentConfigsToDisk(agentConfigs);

      res.status(201).json({
        success: true,
        thread_id,
        message: "Agent configuration created successfully",
      });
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
      const { thread_id, message } = req.body;

      // Validation
      if (!thread_id || typeof thread_id !== "string" || thread_id.trim() === "") {
        return res.status(400).json({ error: "thread_id is required" });
      }
      if (!message || typeof message !== "string" || message.trim() === "") {
        return res.status(400).json({ error: "message is required" });
      }
      // Look up agent configuration
      const config = agentConfigs.get(thread_id);
      if (!config) {
        return res.status(404).json({
          error: "Agent configuration not found. Register agent first using /api/agent/register",
        });
      }
      const { userId, calendarId } = config;

      // If the agent thread has not been linked to a Google user or calendar yet,
      // return an informative error so clients can guide the user to finish setup.
      if (!userId) {
        return res.status(409).json({
          error: "Agent not linked to a Google user",
          action: "Run calendar selection after OAuth",
          hint: "Call POST /api/agent/calendar with { thread_id, userId, calendar_id }",
        });
      }
      if (!calendarId) {
        return res.status(409).json({
          error: "No calendar selected for this agent",
          action: "Select a calendar",
          hint: "Call POST /api/agent/calendar with { thread_id, userId, calendar_id }",
        });
      }

      // Re-render system prompt at call time so date stays fresh
      const freshSystemPrompt = renderSystemPrompt({
        business_name: config.business_name,
        business_type: config.business_type,
        business_hours: config.business_hours,
        services: config.services,
      });

      // Invoke agent with the fresh system prompt
      const agentState = await agent.invoke(
        { messages: [new HumanMessage(message)] },
        {
          context: {
            systemPrompt: freshSystemPrompt,
            userId: userId,
            calendarId,
          },
          configurable: { thread_id },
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
      res.status(200).json({
        success: true,
        thread_id,
        response: responseContent,
      });
    } catch (error: any) {
      logger.error(`Failed to process message: ${error.message}`, {
        error: error.stack,
        thread_id: req.body.thread_id,
      });
      res.status(500).json({
        error: "Failed to process message",
        details: error.message,
      });
    }
  });

  app.post("/api/agent/calendar", async (req, res) => {
    try {
      const {
        thread_id,
        calendar_id,
        calendar_name,
        calendar_primary,
        userId,
        google_user_id,
      } = req.body ?? {};

      if (!thread_id || typeof thread_id !== "string" || thread_id.trim() === "") {
        return res.status(400).json({ error: "thread_id is required" });
      }
      if (!calendar_id || typeof calendar_id !== "string" || calendar_id.trim() === "") {
        return res.status(400).json({ error: "calendar_id is required" });
      }

      const existing = agentConfigs.get(thread_id);
      if (!existing) {
        return res.status(404).json({ error: "Agent configuration not found" });
      }

      let calendarPrimaryValue: boolean | undefined = existing.calendarPrimary;
      if (typeof calendar_primary === "boolean") {
        calendarPrimaryValue = calendar_primary;
      } else if (typeof calendar_primary === "string") {
        calendarPrimaryValue = calendar_primary.toLowerCase() === "true";
      }

      const calendarId = calendar_id.trim();

      const calendarName =
        typeof calendar_name === "string" ? calendar_name.trim() || undefined : undefined;

      const updated: AgentConfig = {
        ...existing,
        calendarId,
        calendarName: calendarName ?? existing.calendarName,
        calendarPrimary: calendarPrimaryValue,
        userId:
          typeof userId === "string" && userId.trim() !== ""
            ? userId.trim()
            : (typeof google_user_id === "string" && google_user_id.trim() !== ""
                ? google_user_id.trim()
                : existing.userId),
      };

      agentConfigs.set(thread_id, updated);
      persistAgentConfigsToDisk(agentConfigs);
      res.status(200).json({ success: true });
    } catch (error: any) {
      logger.error(`Failed to update calendar selection: ${error.message}`, {
        error: error.stack,
        thread_id: req.body?.thread_id,
      });
      res.status(500).json({ error: "Failed to update calendar selection" });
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
