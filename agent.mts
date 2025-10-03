// agent.mts
import dotenv from "dotenv";
// reads .env file, where you can put API keys
// process.env.OPENAI_API_KEY = "sk-...";
// process.env.TAVILY_API_KEY = "tvly-...";
dotenv.config();

import { TavilySearchResults } from "@langchain/community/tools/tavily_search";
import { ChatOpenAI } from "@langchain/openai";
import { MemorySaver } from "@langchain/langgraph";
import { HumanMessage } from "@langchain/core/messages";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import readline from "readline";

// Define the tools for the agent to use
const agentTools = [new TavilySearchResults({ maxResults: 3 })];
const agentModel = new ChatOpenAI({ temperature: 0 });

// Initialize memory to persist state between graph runs
const agentCheckpointer = new MemorySaver();
const agent = createReactAgent({
  llm: agentModel,
  tools: agentTools,
  checkpointSaver: agentCheckpointer,
});

// Now it's time to use!
const agentFinalState = await agent.invoke(
  { messages: [new HumanMessage("what is the current weather in sf")] },
  { configurable: { thread_id: "42" } },
);

console.log(
  agentFinalState.messages[agentFinalState.messages.length - 1].content,
);

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

let messages = [];

while (true) {
  const input: string = await new Promise((resolve) =>
    rl.question("Human: ", resolve)
  );
  if (input.trim().toLowerCase() === "exit") {
    rl.close();
    break;
  }
  messages.push(new HumanMessage(input));
  const agentState = await agent.invoke(
    { messages },
    { configurable: { thread_id: "42" } },
  );
  const reply = agentState.messages[agentState.messages.length - 1].content;
  console.log("Agent:", reply);
}

