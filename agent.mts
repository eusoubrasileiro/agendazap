// agent.mts
import dotenv from "dotenv"; // Load API keys from .env (OPENAI_API_KEY, TAVILY_API_KEY)
dotenv.config();              // Single call at startup
const env = process.env;  // Simplified access to env variables
import { TavilySearchResults } from "@langchain/community/tools/tavily_search"; // Optional search tool
import { ChatOpenAI } from "@langchain/openai";                                 // LLM wrapper
import { MemorySaver } from "@langchain/langgraph";                             // Conversation checkpoint store
import { HumanMessage } from "@langchain/core/messages";                        // Standard message class
import { createReactAgent } from "@langchain/langgraph/prebuilt";               // Prebuilt agent constructor
import { ConsoleCallbackHandler } from "@langchain/core/tracers/console"; 
import { isAIMessage } from "@langchain/core/messages";                          // Type guard for AI messages  
import { showSummaryAndCosts } from "./token-costs";
import readline from "readline";
import winston from "winston";




// Minimal logging (errors only) - inspired on N8N
const logger = winston.createLogger({
  level: "error",
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({
      filename: env.LOG_PATH || "agent-error.log",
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
  model: env.MODEL_NAME || "gpt-5-nano",
  outputVersion: "responses/v1",          // keep output consistent accross different models  
  maxRetries: parseInt(env.MAX_RETRIES) || 3,  // Built-in retry with exponential backoff
  timeout: 30000,  // 30s timeout
  maxOutputTokens: parseInt(env.MAX_COMPLETION_TOKENS),  // hardCap - limit output tokens (so only for controling halucinations) or unexpected long outputs
  temperature : parseFloat(env.MODEL_TEMPERATURE) || 0.0
};

// specific adjustments for gpt-5-nano
if (env.MODEL_NAME == "gpt-5-nano"){
  // gpt-5-nano doesnt support temperature parameter
  delete params.temperature;  
  params = { 
    ...params,
    useResponsesApi: true,
    text: { verbosity: "low" }
    //reasoning: { effort: "minimal" },
  }
}
const context_window_length = -parseInt(env.CONTEXT_WINDOW_LENGTH) || -10;
// Model with built-in retry and token usage tracking
const agentModel = new ChatOpenAI(params);

// Execution tracer (like n8n logs) - shows all LLM calls, tool calls, etc.
// but its very, very noisy (verbose)
// const tracer = new ConsoleCallbackHandler();

// Persist Graph States across invokes (set to null for stateless runs)
// Don't need the agent to remember internal decisions, tool outputs, or resume exactly where it left off across process restarts or multiple callers
// Used by very complex or long graphs, to reuse tool outputs, or pick up exactly where it left off
// I only care about the conversation history (solved by messages array below)
// const agentCheckpointer = null; // MemorySaver();
const agent = createReactAgent({
  llm: agentModel,
  tools: agentTools
//   checkpointSaver: agentCheckpointer,
});

const conversation_thread = "42"; // Arbitrary ID to identify this conversation thread

// Simple stdin/stdout REPL
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

let messages = []; // Accumulated HumanMessages (acts as short-term memory)
let agentState; // Will hold final graph state
let last; // Will hold last message from agent

try {
  while (true) { // Loop until 'exit'
    const input: string = await new Promise((resolve) => rl.question("Human: ", resolve));
    if (input.trim().toLowerCase() === "exit") {
      rl.close();
      break;
    }
    messages.push(new HumanMessage(input)); // Append user input
    try {
      while (true){
        // Invoke with tracing enabled
        agentState = await agent.invoke(
          { messages: messages.slice(context_window_length) }, // Send only the last N messages
          { 
            configurable: { thread_id: conversation_thread }
            // callbacks: [tracer] // Enable execution tracing - if debugging
          },
        );        
        // Extract reply 
        last = agentState.messages[agentState.messages.length - 1];  
        // check from metadata if status is completed otherwise retry
        // this is documented 
        if (last.response_metadata.status !== "completed"){ 
          console.log("Retrying due to incomplete response...", last.response_metadata);
          continue; // Retry logic here
        }
        break; // Exit retry loop on success
      }
      messages.push(last); // Append AI response            
      console.log("Agent:", isAIMessage(last) ? last.text : "");
      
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
  // Only show summary if there are messages 
  if (messages.length > 0 ) {
    showSummaryAndCosts(messages, {
      MODEL_COST_INPUT_1M_TOKENS: parseFloat(env.MODEL_COST_INPUT_1M_TOKENS) || 0.05,
      MODEL_COST_OUTPUT_1M_TOKENS: parseFloat(env.MODEL_COST_OUTPUT_1M_TOKENS) || 0.40,
    });
  }
}

