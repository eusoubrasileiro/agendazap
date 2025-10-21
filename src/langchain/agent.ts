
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
// input for the StateGraph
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


/**
 * Starts a console-based Read-Eval-Print Loop (REPL) for interacting with the agent.
 * 
 * Prompts the user for input, sends the input to the agent, and prints the agent's response.
 * The loop continues until the user enters "exit". After exiting, displays a summary of the
 * conversation and token costs.
 *
 * @param prompt - The system prompt to use for the agent in this session.
 * @param thread_id - An identifier for the conversation thread, used for tracking and context.
 *
 * @remarks
 * - Handles agent invocation errors gracefully, logging them and notifying the user.
 * - Maintains conversation state across turns.
 * - Designed for use in a CLI environment.
 */
async function consoleREPL({prompt, thread_id}: {prompt: string, thread_id: string}) {  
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
          { messages: [new HumanMessage(input)], 
            systemPrompt: prompt
          }, 
          { configurable: { thread_id: thread_id  } }       
        );        
        // Extract reply 
        let last = agentState.messages[agentState.messages.length - 1];  
        console.log("Agent:", isAIMessage(last) ? last.content : "");
        
      } catch (error) {
        logger.error(`Agent invocation failed after retries: ${error.message}`, { 
          error: error.stack,
          input: input,
          thread_id: thread_id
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
}

// Uncomment below to run as standalone script
// // to fetch from database from tenant settings
// let prompt = 'You are a helpful assistant.'; 
// // Arbitrary ID to identify this conversation thread generate per tenant - agent id
// let tennant_thread_id = "42"; 

// // Start the REPL with default prompt and thread_id
// await consoleREPL({prompt: prompt, thread_id: tennant_thread_id});
