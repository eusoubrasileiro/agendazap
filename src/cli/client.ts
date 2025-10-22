import "dotenv/config";

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import prompts, { type PromptObject } from "prompts";

interface RegisterPayload {
  client_id: string;
  agent_id: string;
  business_type: string;
  business_name: string;
  business_hours: string[];
  services: string[];
}

interface RegisterResponse {
  thread_id: string;
}

interface ChatResponse {
  response: string;
  thread_id: string;
}

interface CalendarSummary {
  id: string;
  name: string;
  primary?: boolean;
}

interface GoogleTokens {
  accessToken?: string;
  refreshToken?: string;
  expiryDate?: number;
  scope?: string;
  tokenType?: string;
}

const API_BASE_URL =
  process.env.API_BASE_URL ??
  `http://localhost:${process.env.BACKEND_PORT ?? "3000"}`;

const defaults = {
  client_id: process.env.CLIENT_ID ?? "demo-client",
  agent_id: process.env.AGENT_ID ?? "calendar-01",
  business_type: "salao de beleza",
  business_name: "Espaco Elegance",
  business_hours: "segunda a sabado das 09:00 as 18:00",
  services: "Corte de cabelo, Manicure, Pedicure, Design de sobrancelhas",
  userId: process.env.DEFAULT_USER_ID ?? "demo-user",
};

const STATE_FILE = path.resolve(
  process.cwd(),
  process.env.CLIENT_STATE_PATH ?? ".langgraph-client-state.json"
);

interface PersistedState {
  threadId?: string | null;
  userId?: string | null;
  calendarId?: string | null;
  calendar?: {
    id: string;
    name?: string | null;
    primary?: boolean;
  } | null;
  tokens?: {
    access_token?: string | null;
    refresh_token?: string | null;
    expiry?: number | null;
    scope?: string | null;
    token_type?: string | null;
  } | null;
}

const state: {
  threadId: string | null;
  userId: string;
  calendar: CalendarSummary | null;
  googleTokens: GoogleTokens | null;
} = {
  threadId: null,
  userId: defaults.userId,
  calendar: null,
  googleTokens: null,
};

loadStateFromDisk();

const formatExpiry = (epoch?: number) => {
  if (typeof epoch !== "number" || !Number.isFinite(epoch)) {
    return "unknown";
  }
  const date = new Date(epoch);
  if (Number.isNaN(date.getTime())) {
    return "unknown";
  }
  return date.toISOString();
};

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

    if (parsed.userId && typeof parsed.userId === "string") {
      const trimmed = parsed.userId.trim();
      if (trimmed.length > 0) {
        state.userId = trimmed;
      }
    }

    if (parsed.calendar && typeof parsed.calendar === "object") {
      const { id, name, primary } = parsed.calendar;
      if (typeof id === "string" && id.trim().length > 0) {
        const primaryValue =
          typeof primary === "boolean"
            ? primary
            : typeof primary === "string"
              ? primary.toLowerCase() === "true"
              : undefined;

        state.calendar = {
          id: id.trim(),
          name: typeof name === "string" ? name : undefined,
          primary: primaryValue,
        };
      }
    }

    if (!state.calendar && typeof parsed.calendarId === "string") {
      const calId = parsed.calendarId.trim();
      if (calId.length > 0) {
        state.calendar = { id: calId, name: undefined, primary: undefined };
      }
    }

    if (parsed.tokens && typeof parsed.tokens === "object") {
      const {
        access_token,
        refresh_token,
        expiry,
        scope,
        token_type,
      } = parsed.tokens;

      if (
        access_token ||
        refresh_token ||
        typeof expiry === "number" ||
        scope ||
        token_type
      ) {
        state.googleTokens = {
          accessToken:
            typeof access_token === "string" && access_token.trim().length > 0
              ? access_token
              : undefined,
          refreshToken:
            typeof refresh_token === "string" && refresh_token.trim().length > 0
              ? refresh_token
              : undefined,
          expiryDate: typeof expiry === "number" ? expiry : undefined,
          scope:
            typeof scope === "string" && scope.trim().length > 0
              ? scope
              : undefined,
          tokenType:
            typeof token_type === "string" && token_type.trim().length > 0
              ? token_type
              : undefined,
        };
      }
    }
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
      userId: state.userId,
      calendarId: state.calendar?.id ?? null,
      calendar: state.calendar
        ? {
            id: state.calendar.id,
            name: state.calendar.name ?? null,
            primary: state.calendar.primary ?? null,
          }
        : null,
      tokens: state.googleTokens
        ? {
            access_token: state.googleTokens.accessToken ?? null,
            refresh_token: state.googleTokens.refreshToken ?? null,
            expiry: state.googleTokens.expiryDate ?? null,
            scope: state.googleTokens.scope ?? null,
            token_type: state.googleTokens.tokenType ?? null,
          }
        : null,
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

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expiry_date?: number;
  scope?: string;
  token_type?: string;
}

const fetchGoogleTokens = async (userId: string): Promise<GoogleTokens | null> => {
  const url = new URL("/api/google/credentials", API_BASE_URL);
  url.searchParams.set("userId", userId);

  const response = await fetch(url);

  if (response.status === 404) {
    return null;
  }

  if (!response.ok) {
    throw new Error(
      `Request failed (${response.status}): ${await readBody(response)}`
    );
  }

  const data = (await response.json()) as GoogleTokenResponse;
  return {
    accessToken:
      typeof data.access_token === "string" && data.access_token.trim().length > 0
        ? data.access_token
        : undefined,
    refreshToken:
      typeof data.refresh_token === "string" && data.refresh_token.trim().length > 0
        ? data.refresh_token
        : undefined,
    expiryDate: typeof data.expiry_date === "number" ? data.expiry_date : undefined,
    scope:
      typeof data.scope === "string" && data.scope.trim().length > 0
        ? data.scope
        : undefined,
    tokenType:
      typeof data.token_type === "string" && data.token_type.trim().length > 0
        ? data.token_type
        : undefined,
  };
};

const syncGoogleTokens = async (userId: string) => {
  try {
    const tokens = await fetchGoogleTokens(userId);
    if (!tokens) {
      console.log(
        "\nGoogle tokens not found yet. Complete the OAuth flow in the browser and try again.\n"
      );
      return;
    }
    state.googleTokens = tokens;
    persistState();
    console.log("\nGoogle OAuth tokens saved to .langgraph-client-state.json\n");
  } catch (error) {
    console.error(
      `\nFailed to fetch Google tokens: ${(error as Error).message || error}\n`
    );
  }
};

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
  console.log(`thread_id   : ${state.threadId ?? "(not set)"}`);
  console.log(`userId      : ${state.userId}`);
  const tokenStatus = state.googleTokens
    ? `stored (expires ${formatExpiry(state.googleTokens.expiryDate)})`
    : "(not stored)";
  console.log(`tokens     : ${tokenStatus}`);
  console.log(
    `calendar   : ${
      state.calendar
        ? `${state.calendar.name || state.calendar.id}${
            state.calendar.primary ? " (primary)" : ""
          }`
        : "(not selected)"
    }`
  );
  console.log("");
};

const registerAgent = async () => {
  const answers = await ask<{
    client_id: string;
    agent_id: string;
    business_type: string;
    business_name: string;
    business_hours: string;
    services: string;
  }>([
    {
      type: "text",
      name: "client_id",
      message: "Client ID",
      initial: defaults.client_id,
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
      message: "Business type",
      initial: defaults.business_type,
    },
    {
      type: "text",
      name: "business_name",
      message: "Business name",
      initial: defaults.business_name,
    },
    {
      type: "text",
      name: "business_hours",
      message: "Business hours (comma separated)",
      initial: defaults.business_hours,
    },
    {
      type: "text",
      name: "services",
      message: "Services (comma separated)",
      initial: defaults.services,
    },
  ]);

  if (!answers) return;

  const payload: RegisterPayload = {
    client_id: answers.client_id,
    agent_id: answers.agent_id,
    business_type: answers.business_type,
    business_name: answers.business_name,
    business_hours: parseList(answers.business_hours),
    services: parseList(answers.services),
  };

  const response = await postJson<RegisterResponse>(
    "/api/agent/register",
    payload
  );
  state.threadId = response.thread_id;
  state.calendar = null;
  persistState();

  console.log(`\nRegistered agent. thread_id=${state.threadId}\n`);
};

const chatWithAgent = async () => {
  const threadId = ensureThreadId();
  console.log("\nChat mode. Type `exit` to leave.\n");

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

    try {
      const response = await postJson<ChatResponse>("/api/agent/chat", {
        thread_id: threadId,
        message,
      });

      console.log(`\nAgent (${response.thread_id}): ${response.response}\n`);
    } catch (error) {
      console.error(
        `\nchat failed: ${(error as Error).message || error}\n`
      );
    }
  }
};

const startGoogleOAuth = async () => {
  const result = await ask<{ userId: string }>({
    type: "text",
    name: "userId",
    message: "Google user ID",
    initial: state.userId,
  });

  if (!result) return;

  state.userId = result.userId.trim() || state.userId;
  state.googleTokens = null;
  persistState();

  const url = new URL("/api/google/connect", API_BASE_URL);
  url.searchParams.set("userId", state.userId);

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

    const ack = await ask<{ done: string }>({
      type: "text",
      name: "done",
      message: "Press ENTER after completing OAuth (type skip to postpone token sync)",
      initial: "",
    });

    if (ack && typeof ack.done === "string") {
      if (ack.done.trim().toLowerCase() !== "skip") {
        await syncGoogleTokens(state.userId);
      } else {
        console.log(
          "\nSkipped token download. Run \"Register Google OAuth\" later to sync tokens.\n"
        );
      }
    } else {
      console.log("\nToken sync cancelled.\n");
    }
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

  const result = await ask<{ userId: string }>({
    type: "text",
    name: "userId",
    message: "Google user ID",
    initial: state.userId,
  });

  if (!result) return;

  state.userId = result.userId.trim() || state.userId;
  persistState();

  if (!state.userId) {
    console.log("\nNo userId set. Use the OAuth flow first.\n");
    return;
  }

  const query = new URLSearchParams({ userId: state.userId });
  const calendars = await getJson<CalendarSummary[]>(
    `/api/google/calendar?${query.toString()}`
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
    thread_id: threadId,
    calendar_id: chosen.id,
    calendar_name: chosen.name,
    calendar_primary: Boolean(chosen.primary),
    google_user_id: state.userId,
  });

  state.calendar = chosen;
  persistState();

  console.log(
    `\nCalendar selected: ${chosen.name || chosen.id}${
      chosen.primary ? " (primary)" : ""
    }\n`
  );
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
