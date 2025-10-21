
import { HumanMessage, AIMessage, RemoveMessage } from "@langchain/core/messages";                        // Standard message class
import { createAgent, createMiddleware, dynamicSystemPromptMiddleware } from "langchain";            
import { tool } from "@langchain/core/tools";                                 // Tool wrapper
import { ChatOpenAI } from "@langchain/openai";               // Prebuilt agent constructor
// import { type Runtime } from "@langchain/langgraph";  // maybe should use for type checking
import * as z from "zod";
import { config as appConfig} from "./setup";
//import { createGoogleCalendarTools } from "./google-calendar-tools";

//const agentTools = createGoogleCalendarTools();
const agentTools = [];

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

// Agent state schema argument 
const contextAgent = z.object({
  // for dynamic system prompt
  systemPrompt: z.string(),
  // for google-calendar tools
  userId: z.string().optional(),
  calendarId: z.string().optional()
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
