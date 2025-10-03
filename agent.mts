// agent.mts
import dotenv from "dotenv"; // Load API keys from .env (OPENAI_API_KEY, TAVILY_API_KEY)
dotenv.config();              // Single call at startup

import { TavilySearchResults } from "@langchain/community/tools/tavily_search"; // Optional search tool
import { ChatOpenAI } from "@langchain/openai";                                 // LLM wrapper
import { MemorySaver } from "@langchain/langgraph";                             // Conversation checkpoint store
import { HumanMessage } from "@langchain/core/messages";                        // Standard message class
import { createReactAgent } from "@langchain/langgraph/prebuilt";               // Prebuilt agent constructor
import readline from "readline";
import winston from "winston";

// Minimal logging (errors only) - inspired on N8N
const logger = winston.createLogger({
  level: "error",
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({
      filename: process.env.LOG_PATH || "agent-error.log",
      maxsize: 5 * 1024 * 1024, // 5MB per file
      maxFiles: 5,               // Keep up to 5 rotated files
      tailable: true,            // Rotate by appending .1, .2, etc.
    }),
  ],
});

// Tools the agent may call (remove Tavily for pure chat)
// I had to create an account on Tavily to get an API key and free tier
// other Search tools: SerpAPI, GoogleCustomSearch, BingSearch, DuckDuckGoSearc
const agentTools = [new TavilySearchResults({ maxResults: 3 })];
// Deterministic model config (temperature 0)
const agentModel = new ChatOpenAI({ temperature: 0 });

// Persist conversation across invokes (set to null for stateless runs)
const agentCheckpointer = new MemorySaver();
const agent = createReactAgent({
  llm: agentModel,
  tools: agentTools,
  checkpointSaver: agentCheckpointer,
});

// Simple stdin/stdout REPL
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

let messages = []; // Accumulated HumanMessages (acts as short-term memory)

while (true) { // Loop until 'exit'
  const input: string = await new Promise((resolve) => rl.question("Human: ", resolve));
  if (input.trim().toLowerCase() === "exit") {
    rl.close();
    break;
  }
  messages.push(new HumanMessage(input)); // Append user input
  let agentState; // Will hold final graph state
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      agentState = await agent.invoke(
        { messages },
        { configurable: { thread_id: "42" } },
      );
    } catch (error) {
      logger.error(`OpenAI invocation failed: ${error} retrying ${attempt}/3`);
      console.log("Agent: Sorry, there was an error processing your request.");
      continue; // Retry up to 3 times
    }
  }
  const reply = agentState.messages[agentState.messages.length - 1].content;
  console.log("Agent:", reply);
}

