import { AIMessage, BaseMessage } from "@langchain/core/messages";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { logger } from "../logger";

export interface TokenCosts {
  modelCostInput1M: number;
  modelCostOutput1M: number;
  modelCostInputCached1M: number;
}

export interface TokenCostsSummary {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
  inputCost: number;
  outputCost: number;
  cachedInputCost: number;
  totalCost: number;
}

const USAGE_FILE = path.resolve(process.cwd(), "server-token-usage.json");

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

interface UsageRecordOnDisk {
  totals: UsageTotals;
  seen?: string[];
}

export const tokenUsageTotals = new Map<string, UsageTotals>();
const tokenUsageSeenIds = new Map<string, Set<string>>();

export function loadTokenUsageFromDisk() {
  try {
    if (!existsSync(USAGE_FILE)) return;
    const raw = readFileSync(USAGE_FILE, "utf-8");
    if (!raw.trim()) return;
    const data = JSON.parse(raw) as Record<string, UsageRecordOnDisk | UsageTotals>;
    for (const [threadId, record] of Object.entries(data)) {
      if ("totals" in record) {
        const rec = record as UsageRecordOnDisk;
        tokenUsageTotals.set(threadId, {
          inputTokens: rec.totals?.inputTokens ?? 0,
          outputTokens: rec.totals?.outputTokens ?? 0,
          cachedInputTokens: rec.totals?.cachedInputTokens ?? 0,
        });
        tokenUsageSeenIds.set(threadId, new Set(rec.seen ?? []));
      } else {
        const totals = record as UsageTotals;
        tokenUsageTotals.set(threadId, {
          inputTokens: totals.inputTokens ?? 0,
          outputTokens: totals.outputTokens ?? 0,
          cachedInputTokens: totals.cachedInputTokens ?? 0,
        });
        tokenUsageSeenIds.set(threadId, new Set());
      }
    }
  } catch (error) {
    logger.error(`Failed to load token usage: ${(error as Error).message}`, {
      error,
    });
  }
}

export function persistTokenUsageToDisk() {
  try {
    const out: Record<string, UsageRecordOnDisk> = {};
    for (const [threadId, totals] of tokenUsageTotals.entries()) {
      out[threadId] = {
        totals,
        seen: Array.from(tokenUsageSeenIds.get(threadId) ?? []),
      };
    }
    writeFileSync(USAGE_FILE, JSON.stringify(out, null, 2) + "\n", "utf-8");
  } catch (error) {
    logger.error(
      `Failed to persist token usage: ${(error as Error).message}`,
      { error }
    );
  }
}

export function addUsageFromMessages(threadId: string, messages: BaseMessage[]) {
  let incInput = 0;
  let incOutput = 0;
  let incCached = 0;

  const seen = tokenUsageSeenIds.get(threadId) ?? new Set<string>();
  tokenUsageSeenIds.set(threadId, seen);
  // only AI messages have needed usage data
  const aiMessages = messages.filter((m) => m.type === "ai") as AIMessage[];
  for (const msg of aiMessages) {
    // Determine a stable id for the message to avoid double counting
    const anyMsg = msg as any;
    const id: string = anyMsg.id;    

    if (seen.has(id)) continue; // already seen ignore

    // Count this message once
    if ((msg as any).usage_metadata) {
      const um: any = (msg as any).usage_metadata; // only to avoid lint error
      incInput += um?.input_tokens || 0;
      incOutput += um?.output_tokens || 0;
    }
    incCached += (anyMsg?.response_metadata?.usage?.prompt_tokens_details?.cached_tokens) || 0;

    seen.add(id);
  }

  if (incInput || incOutput || incCached) {
    const current = tokenUsageTotals.get(threadId) || {
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
    };
    const updated: UsageTotals = {
      inputTokens: current.inputTokens + incInput,
      outputTokens: current.outputTokens + incOutput,
      cachedInputTokens: current.cachedInputTokens + incCached,
    };
    tokenUsageTotals.set(threadId, updated);
    persistTokenUsageToDisk();
  }
}

// Pure calculator: returns summary/costs without printing
export function calculateSummaryAndCosts(
  threadId: string,
  env: TokenCosts
): TokenCostsSummary {

  const totals = tokenUsageTotals.get(threadId) || {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
  };

  const inputTokens = totals.inputTokens;
  const outputTokens = totals.outputTokens;
  const cachedInputTokens = totals.cachedInputTokens;

  const inputCost = ((inputTokens - cachedInputTokens) / 1_000_000) * env.modelCostInput1M;
  const outputCost = (outputTokens / 1_000_000) * env.modelCostOutput1M;
  const cachedInputCost =
    cachedInputTokens > 0
      ? (cachedInputTokens / 1_000_000) * env.modelCostInputCached1M
      : 0;

  const totalCost = inputCost + outputCost + cachedInputCost;

  return {
    inputTokens,
    outputTokens,
    cachedInputTokens,
    totalTokens: inputTokens + outputTokens,
    inputCost,
    outputCost,
    cachedInputCost,
    totalCost,
  };
}
