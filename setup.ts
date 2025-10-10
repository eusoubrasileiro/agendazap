import dotenv from "dotenv"; // Load API keys from .env (OPENAI_API_KEY, TAVILY_API_KEY)
import { ChatOpenAIFields } from "@langchain/openai";     
//import { PostgresSaver } from "@langchain-langgraph/postgres-saver";
import { MemorySaver } from "@langchain/langgraph";
//import { TavilySearchResults } from "@langchain/community/tools/tavily_search"; // Optional search tool


// loads .env file contents into process.env
dotenv.config();            
// Simplified access to env variables
const env = process.env;  


// Extended ChatOpenAI parameters interface
interface ChatOpenAIParams extends ChatOpenAIFields {
    model: string;
    outputVersion: string;    
    temperature: number;
    maxRetries: number;    
    timeout: number;  
    // hardCap - limit output tokens (for controlling hallucinations or unexpected long outputs)
    maxOutputTokens: number;
}

export interface TokenCosts {
  modelCostInput1M: number;
  modelCostOutput1M: number;
  modelCostInputCached1M: number;
}

// Application configuration interface
interface AppConfig {
    modelParams: ChatOpenAIParams;  
    // token related costs per 1M tokens
    modelCosts: TokenCosts;
    // tools to be used by the agent    
    agentTools: any[];
    // memory and state persistence across invocations
    agentCheckpointer: any;
    // last-N windowing for context (0=all)
    contextWindowLength: number;
}

// Tools the agent may call (remove Tavily for pure chat)
// I had to create an account on Tavily to get an API key and free tier
// other Search tools: SerpAPI, GoogleCustomSearch, BingSearch, DuckDuckGoSearc
// const agentTools = [new TavilySearchResults({ maxResults: 3 })];
const agentTools: any[] = [];

// Persist states/messages across invokes
// const agentCheckpointer = await PostgresSaver.fromConnString(process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/langgraph");
// await agentCheckpointer.setup();  // <-- creates tables if missing
const agentCheckpointer = new MemorySaver();

// Application configuration from environment variables with defaults
export const config: AppConfig = {
    modelParams: {
        model: env.MODEL_NAME ?? "gpt-4.1-nano",
        outputVersion: env.OUTPUT_VERSION ?? "responses/v1", // keep output consistent accross different models
        maxRetries: parseInt(env.MAX_RETRIES ?? "3"),
        timeout: 30000, // 30s timeout
        maxOutputTokens: parseInt(env.MAX_OUTPUT_TOKENS ?? "1024"),
        temperature: parseFloat(env.MODEL_TEMPERATURE ?? "0.0"), // deterministic
    },
    modelCosts: { // default for gpt-4.1-nano
        modelCostInput1M: parseFloat(env.MODEL_COST_INPUT_1M ?? "0.10"), 
        modelCostOutput1M: parseFloat(env.MODEL_COST_OUTPUT_1M ?? "0.40"), 
        modelCostInputCached1M: parseFloat(env.MODEL_COST_INPUT_CACHED_1M ?? "0.025"), 
    },
    contextWindowLength: parseInt(env.CONTEXT_WINDOW_LENGTH ?? "10"), // last-N messages, 0=all
    agentTools: agentTools, // no extra tools by default
    agentCheckpointer: agentCheckpointer
};


