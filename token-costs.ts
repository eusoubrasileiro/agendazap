
// Type for a message with optional usage_metadata
export interface UsageMetadata {
  input_tokens?: number;
  output_tokens?: number;
}

export interface AgentMessage {
  role: string;
  content: string;
  usage_metadata?: UsageMetadata;
}

export interface CostEnv {
  MODEL_COST_INPUT_1M_TOKENS: number;
  MODEL_COST_OUTPUT_1M_TOKENS: number;
}

// Function to show summary and costs for an array of messages
export function showSummaryAndCosts(messages: AgentMessage[], env: CostEnv): void {
  console.log("\n=== Token Cost Execution Summary ===");
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  for (const msg of messages) {
    if (msg.usage_metadata) {
      totalInputTokens += msg.usage_metadata.input_tokens || 0;
      totalOutputTokens += msg.usage_metadata.output_tokens || 0;
    }
  }

  console.log(`Input tokens: ${totalInputTokens}`);
  console.log(`Output tokens: ${totalOutputTokens}`);
  console.log(`Total tokens: ${totalInputTokens + totalOutputTokens}`);

  // Cost calculation for gpt-5-nano (or any model, values from env)
  const inputCost = (totalInputTokens / 1000000) * env.MODEL_COST_INPUT_1M_TOKENS;
  const outputCost = (totalOutputTokens / 1000000) * env.MODEL_COST_OUTPUT_1M_TOKENS;
  const totalCost = inputCost + outputCost;

  console.log(`Estimated cost: $${totalCost.toFixed(9)}`);
  console.log("========================\n");
}