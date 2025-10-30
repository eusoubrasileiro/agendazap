
import { createAgent, createMiddleware, dynamicSystemPromptMiddleware } from "langchain";            
import { ChatOpenAI } from "@langchain/openai";               // Prebuilt agent constructor
// import { type Runtime } from "@langchain/langgraph";  // maybe should use for type checking
import * as z from "zod";
import { config as appConfig} from "./setup";
import { createGoogleCalendarTools } from "@langchain/calendar-tools/main";

// Initialize Google Calendar tools
const agentTools = createGoogleCalendarTools();

// see setup.ts for params
const agentModel = new ChatOpenAI(appConfig.modelParams);

// last-N windowing, non-destructive, a middleware only with wrapModelCall
const trimMessages = createMiddleware({
  name: "TrimMessages",
  wrapModelCall: (request, handler) => {
    const messages = request.messages ?? [];
    // Get last-N messages, ensuring we start from the last human message
    let start = Math.max(0, messages.length - appConfig.contextWindowLength);
    while (start < messages.length && messages[start].type !== "human") start++;
    return handler({
      ...request,
      messages: [...messages.slice(start)]  // Recent messages
    });
  },
});

// Agent state schema argument (minimal + permissions)
// - agent_config_id: used by tools (via resolver) to fetch owner_id + calendarId
// - customer_id: caller identity, used by tools to enforce per-customer permissions
const contextAgent = z.object({
  systemPrompt: z.string(),
  agent_config_id: z.string(),
  customer_id: z.string(),
});

// used before calling the LLM to set dynamic system prompt
const customSystemPrompt =  dynamicSystemPromptMiddleware<z.infer<typeof contextAgent>>((_, runtime) => { 
  return runtime.context.systemPrompt as string;
});


// Order of operations (simplified): preModelHook → prompt → LLM.
// prompt: can be a function that returns the final list of messages
// prompt: is the real prompt seen by the LLM
export const agent = createAgent({
  model: agentModel,
  tools: agentTools,  
  checkpointer: appConfig.agentCheckpointer,  
  contextSchema: contextAgent,
  middleware : [trimMessages, customSystemPrompt] // order matters - first trimMessages, then set system prompt
});
