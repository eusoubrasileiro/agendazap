import dotenv from "dotenv"; // Load API keys from .env (OPENAI_API_KEY, TAVILY_API_KEY)
//import { PostgresSaver } from "@langchain-langgraph/postgres-saver";
import { logger }  from "logger";
import { MemorySaver } from "@langchain/langgraph";


// loads .env file contents into process.env
dotenv.config();            
// Simplified access to env variables
const env = process.env;  


// Extended ChatOpenAI parameters interface
interface ChatOpenAIParams {
    useResponsesApi: boolean; // whether to use the new response API    
    model: string;
    temperature: number;
    maxRetries: number;    
    timeout: number;  
    // hardCap - limit output tokens (for controlling hallucinations or unexpected long outputs)
    maxTokens: number;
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
    // memory and state persistence across invocations
    agentCheckpointer: any;
    // last-N windowing for context (0=all)
    contextWindowLength: number;
}


// Persist states/messages across invokes
// const agentCheckpointer = await PostgresSaver.fromConnString(process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/langgraph");
// await agentCheckpointer.setup();  // <-- creates tables if missing
const agentCheckpointer = new MemorySaver();

// Application configuration from environment variables with defaults
export const config: AppConfig = {
    modelParams: {
        useResponsesApi: false, // we dont need builtin tools or other OpenAI features yet
        model: env.MODEL_NAME ?? "gpt-4.1-nano",
        maxRetries: parseInt(env.MAX_RETRIES ?? "3"),
        timeout: 30000, // 30s timeout
        maxTokens: parseInt(env.MAX_OUTPUT_TOKENS ?? "1024"),
        temperature: parseFloat(env.MODEL_TEMPERATURE ?? "0.0"), // deterministic
    },
    modelCosts: { // default for gpt-4.1-nano
        modelCostInput1M: parseFloat(env.MODEL_COST_INPUT_1M_TOKENS ?? "0.10"), 
        modelCostOutput1M: parseFloat(env.MODEL_COST_OUTPUT_1M_TOKENS ?? "0.40"), 
        modelCostInputCached1M: parseFloat(env.MODEL_COST_INPUT_CACHED_1M_TOKENS ?? "0.025"), 
    },
    contextWindowLength: parseInt(env.CONTEXT_WINDOW_LENGTH ?? "10"), // last-N messages, 0=all
    agentCheckpointer: agentCheckpointer
};

const configForLog = {
    ...config,
    agentCheckpointer: config.agentCheckpointer?.constructor?.name ?? "unknown"
};

logger.info("Startup configuration", {
    environment: {
        OPENAI_API_KEY: env.OPENAI_API_KEY ? "set" : "NOT SET",
        GOOGLE_REDIRECT_URI: env.GOOGLE_REDIRECT_URI || "NOT SET",
        GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID ? "set" : "NOT SET",
        GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET ? "set" : "NOT SET",
        FRONT_END_URL: env.FRONTEND_URL || "NOT SET"
    },
    config: configForLog,
});
