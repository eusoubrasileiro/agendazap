import { Annotation, messagesStateReducer } from "@langchain/langgraph";
import { HumanMessage, BaseMessage, isAIMessage, SystemMessage } from "@langchain/core/messages";                        // Standard message class
import { createReactAgent } from "@langchain/langgraph/prebuilt";               // Prebuilt agent constructor
import { ChatOpenAI } from "@langchain/openai";                                 // LLM wrapper
import { config } from "./setup";
import { logger } from "./logger";
import { showSummaryAndCosts } from "./token-costs";
import readline from "readline";

// see setup.ts for params
const agentModel = new ChatOpenAI(config.modelParams); 

// last-N windowing, non-destructive
const preModelHook = (state: { messages: BaseMessage[] }
) => {
  const msgs = state.messages ?? [];
  const N = config.contextWindowLength; // all if 0
  let start = Math.max(0, msgs.length - N);
  while (start < msgs.length && msgs[start]._getType() !== "human") start++;
  return { llm_input_messages: msgs.slice(start) }; // model sees only this window
};

// 1) Custom State schema: messages + systemPrompt
const AgentState = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: messagesStateReducer,
    default: () => [],
  }),
  systemPrompt: Annotation<string>(),
});

// Order of operations (simplified): preModelHook → prompt → LLM.
// prompt: can be a function that returns the final list of messages
// prompt: is the real prompt seen by the LLM
export const agent = createReactAgent({
  llm: agentModel,
  tools: config.agentTools,  
  preModelHook: preModelHook,  
  checkpointSaver: config.agentCheckpointer,
  stateSchema: AgentState,
  prompt : (state) => {
    // systemPrompt goes first
    const baseMessages = (state as any).llmInputMessages?.length
      ? (state as any).llmInputMessages
      : state.messages;
    return [new SystemMessage(state.systemPrompt), ...baseMessages];
  }
});


// Simple stdin/stdout REPL
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

let agentState; // Will hold final graph state

try {
  while (true) { // Loop until 'exit'
    // to fetch from database from tenant settings
    let prompt = 'You are a helpful assistant.'; 
    // Arbitrary ID to identify this conversation thread generate per tenant - agent id
    let tennant_thread_id = "42"; 

    const input: string = await new Promise((resolve) => rl.question("Human: ", resolve));
    if (input.trim().toLowerCase() === "exit") {
      rl.close();
      break;
    }
    try {      
      agentState = await agent.invoke(
        { messages: [new HumanMessage(input)], 
          systemPrompt: prompt
        }, 
        { configurable: { thread_id: tennant_thread_id  } }       
      );        
      // Extract reply 
      let last = agentState.messages[agentState.messages.length - 1];  
      console.log("Agent:", isAIMessage(last) ? last.content : "");
      
    } catch (error) {
      logger.error(`Agent invocation failed after retries: ${error.message}`, { 
        error: error.stack,
        input: input,
        thread_id: tennant_thread_id
      });
      console.log("Agent: Sorry, I'm having trouble right now. Please try again later.");      
      break; // Exit loop on persistent failure, 30 seconds is enough wait time 
    }
  }
}
finally {  
  if (agentState) {
      showSummaryAndCosts(agentState.messages, config.modelCosts);
  }
}
