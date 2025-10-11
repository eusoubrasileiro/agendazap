import express from "express";
import { agent } from "./agent.mts";
import { logger } from "./logger";
import { HumanMessage, isAIMessage } from "@langchain/core/messages";

// In-memory storage for agent configurations
// Key: thread_id (${client_id}-${agent_id})
// Value: { systemPrompt, client_id, agent_id, business_type, services }
const agentConfigs = new Map<string, {
  systemPrompt: string;
  client_id: string;
  agent_id: string;
  business_type: string;
  services: string[];
}>();

// Initialize Express app
const app = express();
app.use(express.json());

// Route 1: Register Agent Configuration
app.post("/api/agent/register", async (req, res) => {
  try {
	const { client_id, agent_id, business_type, services } = req.body;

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

	// Check if already exists
	if (agentConfigs.has(thread_id)) {
	  return res.status(409).json({
		error: "Agent configuration already exists for this client_id/agent_id combination"
	  });
	}

	// Generate system prompt
	const services_joined = services.join(", ");
	const systemPrompt = `You are a helpful assistant for a ${business_type}. You offer the following services: ${services_joined}. Help customers with inquiries about these services.`;

	// Store configuration
	agentConfigs.set(thread_id, {
	  systemPrompt,
	  client_id,
	  agent_id,
	  business_type,
	  services
	});

	res.status(201).json({
	  success: true,
	  thread_id,
	  message: "Agent configuration created successfully"
	});

  } catch (error: any) {
	logger.error(`Failed to register agent: ${error.message}`, { error: error.stack });
	res.status(500).json({
	  error: "Internal server error",
	  details: error.message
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
		error: "Agent configuration not found. Register agent first using /api/agent/register"
	  });
	}
	// Invoke agent
	const agentState = await agent.invoke(
	  {
		messages: [new HumanMessage(message)],
		systemPrompt: config.systemPrompt
	  },
	  {
		configurable: { thread_id: thread_id }
	  }
	);
	// Extract last message content
	const lastMessage = agentState.messages[agentState.messages.length - 1];
	const responseContent = isAIMessage(lastMessage) ? lastMessage.content : "";
	// Return response
	res.status(200).json({
	  success: true,
	  thread_id,
	  response: responseContent
	});

  } catch (error: any) {
	logger.error(`Failed to process message: ${error.message}`, {
	  error: error.stack,
	  thread_id: req.body.thread_id
	});
	res.status(500).json({
	  error: "Failed to process message",
	  details: error.message
	});
  }
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Express server running on port ${PORT}`);
  console.log(`Register agent: POST http://localhost:${PORT}/api/agent/register`);
  console.log(`Chat with agent: POST http://localhost:${PORT}/api/agent/chat`);
});