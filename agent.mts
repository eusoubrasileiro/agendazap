// agent.mts
import dotenv from "dotenv"; // Load API keys from .env (OPENAI_API_KEY, TAVILY_API_KEY)
dotenv.config();              // Single call at startup
const env = process.env;  // Simplified access to env variables

import { createReactAgent } from "@langchain/langgraph/prebuilt";               // Prebuilt agent constructor
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { ChatPromptTemplate, MessagesPlaceholder } from "@langchain/core/prompts";
import { HumanMessage } from "@langchain/core/messages";                        // Standard message class
import { BaseMessage } from "@langchain/core/messages";
import { isAIMessage } from "@langchain/core/messages";                          // Type guard for AI messages  
import { TavilySearchResults } from "@langchain/community/tools/tavily_search"; // Optional search tool
import { ChatOpenAI } from "@langchain/openai";                                 // LLM wrapper
import { showSummaryAndCosts } from "./token-costs";
import readline from "readline";
import winston from "winston";

// Minimal logging (errors only) - inspired on N8N codebase
const logger = winston.createLogger({
  level: "error",
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({
      filename: env.LOG_PATH ?? "agent-error.log",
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

let params = {
  model: env.MODEL_NAME ?? "gpt-4.1-nano",
  outputVersion: "responses/v1",          // keep output consistent accross different models  
  maxRetries: parseInt(env.MAX_RETRIES ?? "3"),  // Built-in retry with exponential backoff
  timeout: 30000,  // 30s timeout
  // hardCap - limit output tokens (so only for controling halucinations) or unexpected long outputs
  maxOutputTokens: parseInt(env.MAX_OUTPUT_TOKENS ?? "1024"),  
  temperature : parseFloat(env.MODEL_TEMPERATURE ?? "0.0")
};

const context_window_length = -parseInt(env.CONTEXT_WINDOW_LENGTH ?? "10");


// Model with built-in retry and token usage tracking
const agentModel = new ChatOpenAI(params);

// ---------- fixed system prompt (keep this text stable for prompt caching) ----------
// cached tokens are activated automatically for prompts bigger than 1024 tokens (OpenAI)
const SYSTEM_PROMPT = `you are a helpful AI assistant that helps people find information.`

// Standard, cache-friendly prompt template: system first, then chat history.
const prompt = ChatPromptTemplate.fromMessages([
  ["system", SYSTEM_PROMPT],
  new MessagesPlaceholder("messages"),
]);


// last-N windowing, non-destructive
const preModelHook = (state: { messages: BaseMessage[] }) => {
  const msgs = state.messages ?? [];
  const N = context_window_length ?? 10; // all if 0
  let start = Math.max(0, msgs.length - N);
  while (start < msgs.length && msgs[start]._getType() !== "human") start++;
  return { llm_input_messages: msgs.slice(start) }; // model sees only this window
};

// Persist Graph States across invokes (set to null for stateless runs)
// Don't need the agent to remember internal decisions, tool outputs, or resume exactly where it left off across process restarts or multiple callers
// Used by very complex or long graphs, to reuse tool outputs, or pick up exactly where it left off
// I only care about the conversation history (solved by messages array below)
// But this supports postgresql or redis built-in so I need this
const agentCheckpointer = await PostgresSaver.fromConnString(process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/langgraph");
await agentCheckpointer.setup();  // <-- creates tables if missing


export const agent = createReactAgent({
  llm: agentModel,
  tools: agentTools,
  prompt: prompt,
  preModelHook: preModelHook,  
  checkpointSaver: agentCheckpointer,
});

const conversation_thread = "42"; // Arbitrary ID to identify this conversation thread

// Simple stdin/stdout REPL
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

let agentState; // Will hold final graph state

try {
  while (true) { // Loop until 'exit'
    const input: string = await new Promise((resolve) => rl.question("Human: ", resolve));
    if (input.trim().toLowerCase() === "exit") {
      rl.close();
      break;
    }
    try {      
      agentState = await agent.invoke(
        { messages: new HumanMessage(input) }, // Append user input
        { 
          configurable: { thread_id: conversation_thread }
        },
      );        
      // Extract reply 
      let last = agentState.messages[agentState.messages.length - 1];  
      console.log("Agent:", isAIMessage(last) ? last.content : "");
      
    } catch (error) {
      logger.error(`Agent invocation failed after retries: ${error.message}`, { 
        error: error.stack,
        input: input,
        thread_id: conversation_thread
      });
      console.log("Agent: Sorry, I'm having trouble right now. Please try again later.");      
      break; // Exit loop on persistent failure, 30 seconds is enough wait time 
    }
  }
} finally {
  // Only show summary if there are messages ... here are all messages even the filtered ones 
  if (agentState) {
    showSummaryAndCosts(agentState.messages, {
      MODEL_COST_INPUT_1M_TOKENS: parseFloat(env.MODEL_COST_INPUT_1M_TOKENS ?? "0.10"),
      MODEL_COST_OUTPUT_1M_TOKENS: parseFloat(env.MODEL_COST_OUTPUT_1M_TOKENS ?? "0.40"),
      MODEL_COST_INPUT_CACHED_1M_TOKENS: parseFloat(env.MODEL_COST_INPUT_CACHED_1M_TOKENS ?? "0.025"),
    });
  }
}

