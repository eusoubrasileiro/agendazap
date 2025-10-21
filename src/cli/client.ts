import "dotenv/config";

import { prompt } from "enquirer";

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

const state: { threadId: string | null; userId: string } = {
  threadId: null,
  userId: defaults.userId,
};

const parseList = (value: string) =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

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

const ensureThreadId = () => {
  if (!state.threadId) {
    throw new Error('thread_id not set. Run "Register agent" or "Set thread_id".');
  }
  return state.threadId;
};

const showStatus = () => {
  console.log("\nCurrent status");
  console.log("--------------");
  console.log(`API base URL: ${API_BASE_URL}`);
  console.log(`thread_id   : ${state.threadId ?? "(not set)"}`);
  console.log(`userId      : ${state.userId}`);
  console.log("");
};

const registerAgent = async () => {
  const answers = await prompt<{
    client_id: string;
    agent_id: string;
    business_type: string;
    business_name: string;
    business_hours: string;
    services: string;
  }>([
    {
      type: "input",
      name: "client_id",
      message: "Client ID",
      initial: defaults.client_id,
    },
    {
      type: "input",
      name: "agent_id",
      message: "Agent ID",
      initial: defaults.agent_id,
    },
    {
      type: "input",
      name: "business_type",
      message: "Business type",
      initial: defaults.business_type,
    },
    {
      type: "input",
      name: "business_name",
      message: "Business name",
      initial: defaults.business_name,
    },
    {
      type: "input",
      name: "business_hours",
      message: "Business hours (comma separated)",
      initial: defaults.business_hours,
    },
    {
      type: "input",
      name: "services",
      message: "Services (comma separated)",
      initial: defaults.services,
    },
  ]);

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

  console.log(`\nRegistered agent. thread_id=${state.threadId}\n`);
};

const chatWithAgent = async () => {
  const threadId = ensureThreadId();

  const { message } = await prompt<{ message: string }>({
    type: "input",
    name: "message",
    message: "Message",
  });

  if (!message || !message.trim()) {
    console.log("\nNo message sent.\n");
    return;
  }

  const response = await postJson<ChatResponse>("/api/agent/chat", {
    thread_id: threadId,
    message,
  });

  console.log(`\nAgent (${response.thread_id}): ${response.response}\n`);
};

const startGoogleOAuth = async () => {
  const { userId } = await prompt<{ userId: string }>({
    type: "input",
    name: "userId",
    message: "Google user ID",
    initial: state.userId,
  });

  state.userId = userId.trim() || state.userId;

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
    return;
  }

  throw new Error(
    `Google OAuth start failed (${response.status}): ${await readBody(
      response
    )}`
  );
};

const setThreadId = async () => {
  const { threadId } = await prompt<{ threadId: string }>({
    type: "input",
    name: "threadId",
    message: "Set thread_id",
    initial: state.threadId ?? "",
  });

  state.threadId = threadId.trim() || state.threadId;
  console.log(`\nthread_id is now ${state.threadId ?? "(not set)"}\n`);
};

const setUserId = async () => {
  const { userId } = await prompt<{ userId: string }>({
    type: "input",
    name: "userId",
    message: "Set userId",
    initial: state.userId,
  });

  state.userId = userId.trim() || state.userId;
  console.log(`\nuserId is now ${state.userId}\n`);
};

const main = async () => {
  console.log("LangGraph Client CLI");
  console.log("--------------------");
  console.log(`API base URL: ${API_BASE_URL}\n`);

  const actions: Record<
    string,
    () => Promise<void> | void
  > = {
    register: registerAgent,
    chat: chatWithAgent,
    connect: startGoogleOAuth,
    thread: setThreadId,
    user: setUserId,
    status: showStatus,
    exit: () => {
      console.log("\nBye!\n");
      process.exit(0);
    },
  };

  while (true) {
    const { action } = await prompt<{ action: keyof typeof actions }>({
      type: "select",
      name: "action",
      message: "What do you want to do?",
      choices: [
        { name: "register", message: "Register agent" },
        { name: "chat", message: "Chat with agent" },
        { name: "connect", message: "Start Google OAuth" },
        { name: "thread", message: "Set thread_id" },
        { name: "user", message: "Set userId" },
        { name: "status", message: "Show status" },
        { name: "exit", message: "Exit" },
      ],
    });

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
