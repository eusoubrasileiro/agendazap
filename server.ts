import express from "express";
import { agent } from "./agent.mts";
import { HumanMessage } from "@langchain/core/messages";

const app = express();
app.use(express.json());

// Minimal test endpoint for calendar agent
app.post("/api/agent/calendar/test", async (req, res) => {
		try {
			const { userMsg } = req.body;
			// Use the last user message, or empty string if not provided
			const agentState = await agent.invoke(
				{ messages: new HumanMessage(userMsg) },
				{ configurable: { thread_id: "test" } }
			);
			const last = agentState.messages[agentState.messages.length - 1];
			res.json({ reply: last.content });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			res.status(500).json({ error: "Agent error", details: message });
		}
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
	console.log(`Agent test backend running on :${PORT}`);
});
