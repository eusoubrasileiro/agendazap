// reserved: local calculator exists on the server route
import "dotenv/config";

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import prompts, { type PromptObject } from "prompts";
import type { Business, Service } from "../lib/types";
import { businessTypePresets, defaultBusinessHours, defaultBusinessType, defaultServiceDuration } from "../lib/data";

interface RegisterPayload {
  owner_id: string;
  agent_id: string;
  business: Business;
}

interface RegisterResponse { agent_config_id: string; }

interface ChatResponse {
  response: string;
  thread_id: string;
}

interface CalendarSummary {
  id: string;
  name: string;
  primary?: boolean;
}

interface TokenCostsResponse {
  success: boolean;
  thread_id: string;
  totals: {
    input_tokens: number;
    output_tokens: number;
    cached_input_tokens: number;
    total_tokens: number;
  };
  cost: {
    input: number;
    output: number;
    cached_input: number;
    total: number;
    currency: string;
  };
  model_costs_per_1m: {
    modelCostInput1M: number;
    modelCostOutput1M: number;
    modelCostInputCached1M: number;
  };
}


const API_BASE_URL =
  process.env.API_BASE_URL ??
  `http://localhost:${process.env.BACKEND_PORT ?? "3000"}`;

const defaults = {
  owner_id: process.env.CLIENT_ID ?? "demo-owner",
  agent_id: process.env.AGENT_ID ?? "calendar-01",
  owner_id: process.env.DEFAULT_USER_ID ?? "demo-user",
};

const STATE_FILE = path.resolve(
  process.cwd(),
  process.env.CLIENT_STATE_PATH ?? ".langgraph-client-state.json"
);

interface PersistedState {
  threadId?: string | null;
  owner_id?: string | null;
  customerId?: string | null;
}

const state: {
  threadId: string | null;
  owner_id: string;
  customerId: string;
} = {
  threadId: null,
  owner_id: defaults.owner_id,
  customerId: "customer-1",
};

loadStateFromDisk();

function loadStateFromDisk(): void {
  try {
    if (!existsSync(STATE_FILE)) {
      return;
    }
    const raw = readFileSync(STATE_FILE, "utf-8");
    if (!raw.trim()) {
      return;
    }
    const parsed: PersistedState = JSON.parse(raw);

    if (parsed.threadId && typeof parsed.threadId === "string") {
      const trimmed = parsed.threadId.trim();
      state.threadId = trimmed.length > 0 ? trimmed : null;
    }

    if (parsed.owner_id && typeof parsed.owner_id === "string") {
      const trimmed = parsed.owner_id.trim();
      if (trimmed.length > 0) {
        state.owner_id = trimmed;
      }
    }

    if (parsed.customerId && typeof parsed.customerId === "string") {
      const trimmed = parsed.customerId.trim();
      if (trimmed.length > 0) {
        state.customerId = trimmed;
      }
    }

    // calendar selection is stored server-side; CLI keeps only thread/user
  } catch (error) {
    console.error(
      `Failed to load CLI state: ${(error as Error).message ?? error}`
    );
  }
}

function persistState(): void {
  try {
    const payload: PersistedState = {
      threadId: state.threadId,
      owner_id: state.owner_id,
      customerId: state.customerId,
    };
    writeFileSync(STATE_FILE, `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
  } catch (error) {
    console.error(
      `Failed to persist CLI state: ${(error as Error).message ?? error}`
    );
  }
}

const parseList = (value: string) =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

const ask = async <T extends Record<string, unknown>>(
  question: PromptObject | PromptObject[]
): Promise<T | null> => {
  const response = await prompts(question, {
    onCancel: () => {
      console.log("\nCancelled.\n");
      return true;
    },
  });

  if (!response || Object.keys(response).length === 0) {
    return null;
  }

  return response as T;
};

const buildUrl = (path: string) => new URL(path, API_BASE_URL).toString();

const readBody = async (response: Response) => {
  try {
    const json = await response.json();
    return typeof json === "string" ? json : JSON.stringify(json);
  } catch {
    return await response.text();
  }
};

const postJson = async <T>(path: string, body: unknown): Promise<T> => {
  const response = await fetch(buildUrl(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(
      `Request failed (${response.status}): ${await readBody(response)}`
    );
  }

  return (await response.json()) as T;
};

const getJson = async <T>(path: string): Promise<T> => {
  const response = await fetch(buildUrl(path));

  if (!response.ok) {
    throw new Error(
      `Request failed (${response.status}): ${await readBody(response)}`
    );
  }

  return (await response.json()) as T;
};

// No local token sync: backend stores tokens in its own file DB.

const ensureThreadId = () => {
  if (!state.threadId) {
    throw new Error('thread_id not set. Run "Register agent" first.');
  }
  return state.threadId;
};

const showStatus = () => {
  console.log("\nCurrent status");
  console.log("--------------");
  console.log(`API base URL: ${API_BASE_URL}`);
  console.log(`agent_config_id: ${state.threadId ?? "(not set)"}`);
  console.log(`owner_id    : ${state.owner_id}`);
  console.log("");
};

const registerAgent = async () => {
  // Step 1: Ask IDs and business type
  const ids = await ask<{
    owner_id: string;
    agent_id: string;
    business_type: string;
  }>([
    {
      type: "text",
      name: "owner_id",
      message: "Owner ID (business account)",
      initial: defaults.owner_id,
    },
    {
      type: "text",
      name: "agent_id",
      message: "Agent ID",
      initial: defaults.agent_id,
    },
    {
      type: "text",
      name: "business_type",
      message: "Business type (salão|barbearia|quadra)",
      initial: defaultBusinessType,
    },
  ]);

  if (!ids) return;

  const normalizeType = (v: string) => {
    const t = (v || "").toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
    if (t === "salao") return "salão";
    if (t === "barbearia") return "barbearia";
    if (t === "quadra") return "quadra";
    return v as string;
  };

  const businessType = normalizeType(ids.business_type) as Business["businessType"];

  let services: Service[] = [];
  let defaultName = "";

  if (businessType === "salão") {
    // Use preset for salon
    services = businessTypePresets.salon.services.map((s) => ({
      // id omitted (server assigns), active defaulted by Zod
      name: s.name,
      duration: s.duration,
      price: s.price,
    }));
    defaultName = businessTypePresets.salon.name;
  } else {
    const svcAnswer = await ask<{ services: string }>({
      type: "text",
      name: "services",
      message: "Services (comma separated)",
      initial: "",
    });
    if (!svcAnswer) return;
    services = parseList(svcAnswer.services).map((name) => ({
      name,
      duration: defaultServiceDuration,
    }));
  }

  // Step 2: Ask for business name (pre-fill from presets when available)
  const nameAnswer = await ask<{ business_name: string }>({
    type: "text",
    name: "business_name",
    message: "Business name",
    initial: defaultName,
  });
  if (!nameAnswer) return;

  const business: Business = {
    id: `${ids.owner_id}-${ids.agent_id}`,
    name: nameAnswer.business_name,
    businessType,
    businessHours: defaultBusinessHours(),
    services,
    integrations: { googleCalendar: { connected: false } },
  };

  const payload: RegisterPayload = {
    owner_id: ids.owner_id,
    agent_id: ids.agent_id,
    business,
  };

  const response = await postJson<RegisterResponse>(
    "/api/agent/register",
    payload
  );
  state.threadId = response.agent_config_id;
  persistState();
  console.log(`\nRegistered agent. agent_config_id=${state.threadId}\n`);
};

const chatWithAgent = async () => {
  const agentConfigId = ensureThreadId();
  console.log("\nChat mode. Type `exit` to leave.\n");

  // Fetch and show selected calendar for this agent config
  try {
    const params = new URLSearchParams({ agent_config_id: agentConfigId });
    const selected = await getJson<{ calendar_id: string | null; calendar_name: string | null; connected: boolean }>(
      `/api/agent/calendar/selected?${params.toString()}`
    );
    const label = selected.calendar_name || selected.calendar_id || "(none)";
    console.log(`Selected calendar: ${label}`);
  } catch (e) {
    console.log("Selected calendar: (unknown)");
  }

  // Prompt for initial customer_id at the start of chat
  const who = await ask<{ customer_id: string }>({
    type: "text",
    name: "customer_id",
    message: "Customer ID",
    initial: state.customerId,
  });
  if (!who) return;
  let customerId = (who.customer_id || "").trim();
  if (!customerId) return;
  state.customerId = customerId;
  persistState();

  let lastThreadId: string | null = null;

  while (true) {
    const result = await ask<{ message: string }>({
      type: "text",
      name: "message",
      message: "Message",
    });

    if (!result) {
      console.log("\nChat cancelled.\n");
      break;
    }

    const message = (result.message ?? "").trim();

    if (!message) {
      continue;
    }

    if (message.toLowerCase() === "exit") {
      console.log("\nLeaving chat.\n");
      break;
    }

    // No slash-commands; customer_id is editable every turn

    try {
      const response = await postJson<ChatResponse>("/api/agent/chat", {
        agent_config_id: agentConfigId,
        customer_id: customerId,
        message,
      });

      lastThreadId = response.thread_id;
      console.log(`\nAgent (${response.thread_id}): ${response.response}\n`);
    } catch (error) {
      console.error(
        `\nchat failed: ${(error as Error).message || error}\n`
      );
    }
  }

  // show token costs summary after chat session ends for this conversation thread
  if (lastThreadId) {
    await showTokenCostsSummary(lastThreadId);
  }
};

const showTokenCostsSummary = async (threadIdParam?: string) => {
  const threadId = threadIdParam ?? ensureThreadId();
  try {
    const query = new URLSearchParams({ thread_id: threadId });
    const data = await getJson<TokenCostsResponse>(
      `/api/agent/token-costs?${query.toString()}`
    );
    console.log("\n=== Token Cost Execution Summary ===");
    console.log(`Input tokens: ${data.totals.input_tokens}`);
    console.log(`Output tokens: ${data.totals.output_tokens}`);
    console.log(`Cached input tokens: ${data.totals.cached_input_tokens}`);
    console.log(`Total tokens: ${data.totals.total_tokens}`);
    console.log(
      `Estimated cost: $${data.cost.total.toFixed(9)} (${data.cost.currency})`
    );
    console.log("========================\n");
  } catch (error) {
    console.error(
      `\nFailed to fetch token costs: ${(error as Error).message || error}\n`
    );
  }
};

const startGoogleOAuth = async () => {
  const result = await ask<{ owner_id: string }>({
    type: "text",
    name: "owner_id",
    message: "Owner ID (Google account)",
    initial: state.owner_id,
  });

  if (!result) return;

  state.owner_id = result.owner_id.trim() || state.owner_id;
  persistState();

  const url = new URL("/api/google/connect", API_BASE_URL);
  url.searchParams.set("owner_id", state.owner_id);

  const response = await fetch(url, { redirect: "manual" });

  if (response.status === 302) {
    const location = response.headers.get("location");
    if (!location) {
      throw new Error("Google OAuth redirect missing Location header.");
    }

    console.log(
      "\nOpen this URL in your browser to authorise Google Calendar:\n"
    );
    console.log(location);
    console.log("");

    await ask<{ ok: string }>({
      type: "text",
      name: "ok",
      message: "Press ENTER after completing OAuth in the browser",
      initial: "",
    });
    return;
  }

  throw new Error(
    `Google OAuth start failed (${response.status}): ${await readBody(
      response
    )}`
  );
};

const selectCalendar = async () => {
  const threadId = ensureThreadId();

  const result = await ask<{ owner_id: string }>({
    type: "text",
    name: "owner_id",
    message: "Owner ID (Google account)",
    initial: state.owner_id,
  });

  if (!result) return;

  state.owner_id = result.owner_id.trim() || state.owner_id;
  persistState();

  if (!state.owner_id) {
    console.log("\nNo owner_id set. Use the OAuth flow first.\n");
    return;
  }

  const query = new URLSearchParams({ owner_id: state.owner_id });
  const calendars = await getJson<CalendarSummary[]>(
    `/api/google/calendar/list?${query.toString()}`
  );

  if (!calendars.length) {
    console.log("\nNo calendars returned for this user.\n");
    return;
  }

  const selection = await ask<{ calendarId: string }>({
    type: "select",
    name: "calendarId",
    message: "Select calendar",
    choices: calendars.map((calendar) => ({
      title: `${calendar.name || calendar.id}${
        calendar.primary ? " (primary)" : ""
      }`,
      value: calendar.id,
    })),
  });

  if (!selection) {
    console.log("\nCalendar selection cancelled.\n");
    return;
  }

  const chosen = calendars.find((calendar) => calendar.id === selection.calendarId);
  if (!chosen) {
    console.log("\nSelected calendar not found.\n");
    return;
  }

  await postJson<{ success: boolean }>("/api/agent/calendar", {
    agent_config_id: threadId,
    owner_id: state.owner_id,
    calendar_id: chosen.id,
    calendar_name: chosen.name,
  });

  console.log(`\nCalendar selected on server: ${chosen.name || chosen.id}${chosen.primary ? " (primary)" : ""}\n`);
};

const main = async () => {
  console.log("LangGraph Client CLI");
  console.log("--------------------");
  console.log(`API base URL: ${API_BASE_URL}\n`);

  type ActionKey =
    | "register"
    | "chat"
    | "connect"
    | "calendar"
    | "costs"
    | "status"
    | "exit";

  const actions: Record<
    ActionKey,
    () => Promise<void> | void
  > = {
    register: registerAgent,
    chat: chatWithAgent,
    connect: startGoogleOAuth,
    calendar: selectCalendar,
    costs: showTokenCostsSummary,
    status: showStatus,
    exit: () => {
      console.log("\nBye!\n");
      process.exit(0);
    },
  };

  while (true) {
    const selection = await ask<{ action: ActionKey }>({
      type: "select",
      name: "action",
      message: "What do you want to do?",
      choices: [
        { title: "Register agent", value: "register" },
        { title: "Chat with agent", value: "chat" },
        { title: "Register Google OAuth", value: "connect" },
        { title: "Select Google calendar", value: "calendar" },
        { title: "Show token costs summary", value: "costs" },
        { title: "Show status", value: "status" },
        { title: "Exit", value: "exit" },
      ],
    });

    if (!selection) {
      console.log("\nNo action selected. Exiting.\n");
      break;
    }

    const action = selection.action;

    try {
      await actions[action]();
    } catch (error) {
      console.error(
        `\n${action} failed: ${(error as Error).message || error}\n`
      );
    }
  }
};

main().catch((error) => {
  console.error(`Fatal error: ${error?.message ?? error}`);
  process.exit(1);
});
