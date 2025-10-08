import { AIMessage, BaseMessage } from "@langchain/core/messages";



// Type for a message with optional usage_metadata
export interface UsageMetadata {
  input_tokens?: number;
  output_tokens?: number;
}

export interface CostEnv {
  MODEL_COST_INPUT_1M_TOKENS: number;
  MODEL_COST_OUTPUT_1M_TOKENS: number;
  MODEL_COST_INPUT_CACHED_1M_TOKENS: number;
}

// Function to show summary and costs for an array of messages
export function showSummaryAndCosts(messages: BaseMessage [], env: CostEnv): void {
  console.log("\n=== Token Cost Execution Summary ===");
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;

  for (const msg of messages.filter(m => m._getType() === "ai") as AIMessage[]) {
    if (msg.usage_metadata) {
      inputTokens += msg.usage_metadata.input_tokens || 0;
      outputTokens += msg.usage_metadata.output_tokens || 0;
    }
    if(msg.response_metadata?.usage){
      cachedInputTokens += msg.response_metadata.usage.prompt_tokens_details.cached_tokens || 0;
    }
  }  

  console.log(`Input tokens: ${inputTokens}`);
  console.log(`Output tokens: ${outputTokens}`);
  console.log(`Cached input tokens: ${cachedInputTokens}`);
  console.log(`Total tokens: ${inputTokens + outputTokens}`);

  // Cost calculation for gpt-5-nano (or any model, values from env)
  const inputCost = ((inputTokens - cachedInputTokens) / 1000000) * env.MODEL_COST_INPUT_1M_TOKENS;
  const outputCost = (outputTokens / 1000000) * env.MODEL_COST_OUTPUT_1M_TOKENS;
  // cached input tokens might be zero
  const cachedInputCost = (cachedInputTokens > 0) ? ((cachedInputTokens / 1000000)) * env.MODEL_COST_INPUT_CACHED_1M_TOKENS : 0;

  const totalCost = inputCost + outputCost + cachedInputCost;

  console.log(`Estimated cost: $${totalCost.toFixed(9)}`);
  console.log("========================\n");
}