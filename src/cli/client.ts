import "dotenv/config";

import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

interface RegisterPayload {
  client_id: string;
  agent_id: string;
  business_type: string;
  business_name: string;
  business_hours: string[];
  services: string[];
}

interface RegisterResponse {
  success: boolean;
  thread_id: string;
  message: string;
}

interface ChatResponse {
  success: boolean;
  thread_id: string;
  response: string;
}

const rl = readline.createInterface({ input, output });

const API_BASE_URL =
  process.env.API_BASE_URL ??
  `http://localhost:${process.env.BACKEND_PORT ?? "3000"}`;

const defaultRegister: RegisterPayload = {
  client_id: process.env.CLIENT_ID ?? "demo-client",
  agent_id: process.env.AGENT_ID ?? "calendar-01",
  business_type: "salao de beleza",
  business_name: "Espaco Elegance",
  business_hours: ["segunda a sabado das 09:00 as 18:00"],
  services: [
    "Corte de cabelo",
    "Manicure",
    "Pedicure",
    "Design de sobrancelhas",
  ],
};

let currentThreadId: string | null = null;
let currentUserId = process.env.DEFAULT_USER_ID ?? "demo-user";

const question = async (prompt: string, fallback?: string) => {
  const suffix = fallback ? ` (${fallback})` : "";
  const answer = (await rl.question(`${prompt}${suffix}: `)).trim();
  return answer.length > 0 ? answer : fallback ?? "";
};

const parseList = (value: string) =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

const printBanner = () => {
  console.log("\nLangGraph Client REPL");
  console.log("---------------------");
  console.log(`API base URL: ${API_BASE_URL}`);
  console.log("Type `help` to list commands, `exit` to quit.\n");
};

const printHelp = () => {
  console.log("Commands:");
  console.log("  help                 Show this help message");
  console.log("  status               Print current thread/user configuration");
  console.log("  register             Register an agent configuration");
  console.log("  chat [message]       Send a message to the current agent thread");
  console.log("  connect [userId]     Start Google OAuth and print the consent URL");
  console.log("  thread [id]          Show or set the active thread_id");
  console.log("  user [id]            Show or set the default Google OAuth userId");
  console.log("  exit | quit          Leave the REPL\n");
};

const ensureThreadSet = () => {
  if (!currentThreadId) {
    throw new Error(
      "No thread is set. Run `register` or `thread <thread_id>` first."
    );
  }
  return currentThreadId;
};

const registerAgent = async () => {
  console.log("\n-- Agent registration --");

  const payload: RegisterPayload = {
    client_id: await question("client_id", defaultRegister.client_id),
    agent_id: await question("agent_id", defaultRegister.agent_id),
    business_type: await question(
      "business_type",
      defaultRegister.business_type
    ),
    business_name: await question(
      "business_name",
      defaultRegister.business_name
    ),
    business_hours: parseList(
      await question(
        "business_hours (comma separated)",
        defaultRegister.business_hours.join(", ")
      )
    ),
    services: parseList(
      await question(
        "services (comma separated)",
        defaultRegister.services.join(", ")
      )
    ),
  };

  const response = await fetch(`${API_BASE_URL}/api/agent/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errorBody = await safeReadJson(response);
    throw new Error(
      `Registration failed (${response.status}): ${
        errorBody?.error ?? JSON.stringify(errorBody)
      }`
    );
  }

  const data = (await response.json()) as RegisterResponse;
  currentThreadId = data.thread_id;
  console.log(`✔ Registered agent. thread_id=${data.thread_id}\n`);
};

const chatWithAgent = async (initialMessage?: string) => {
  const threadId = ensureThreadSet();
  const message =
    initialMessage && initialMessage.length > 0
      ? initialMessage
      : await question("Message");

  if (!message) {
    console.log("No message to send.\n");
    return;
  }

  const response = await fetch(`${API_BASE_URL}/api/agent/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ thread_id: threadId, message }),
  });

  if (!response.ok) {
    const errorBody = await safeReadJson(response);
    throw new Error(
      `Chat failed (${response.status}): ${
        errorBody?.error ?? JSON.stringify(errorBody)
      }`
    );
  }

  const data = (await response.json()) as ChatResponse;
  console.log(`Agent (${data.thread_id}): ${data.response}\n`);
};

const startGoogleOAuth = async (overrideUserId?: string) => {
  if (overrideUserId && overrideUserId.length > 0) {
    currentUserId = overrideUserId;
  } else {
    currentUserId = await question("userId", currentUserId);
  }

  const url = new URL("/api/google/connect", API_BASE_URL);
  url.searchParams.set("userId", currentUserId);

  const response = await fetch(url, { redirect: "manual" });
  if (response.status === 302) {
    const location = response.headers.get("location");
    if (!location) {
      throw new Error("OAuth redirect missing Location header.");
    }
    console.log(
      "\nOpen this URL in your browser to authorise Google Calendar:\n"
    );
    console.log(location);
    console.log("\nAfter approval you will get redirected back to the backend.\n");
    return;
  }

  const errorBody = await safeReadJson(response);
  throw new Error(
    `Google OAuth start failed (${response.status}): ${
      errorBody?.error ?? JSON.stringify(errorBody)
    }`
  );
};

const safeReadJson = async (response: any) => {
  try {
    return await response.json();
  } catch {
    return await response.text();
  }
};

const showStatus = () => {
  console.log("\nCurrent status:");
  console.log(`  API base URL: ${API_BASE_URL}`);
  console.log(`  thread_id   : ${currentThreadId ?? "(not set)"}`);
  console.log(`  userId      : ${currentUserId}`);
  console.log("");
};

const setThread = (threadId?: string) => {
  if (!threadId) {
    console.log(`Current thread_id: ${currentThreadId ?? "(not set)"}\n`);
    return;
  }
  currentThreadId = threadId;
  console.log(`thread_id set to ${currentThreadId}\n`);
};

const setUser = (userId?: string) => {
  if (!userId) {
    console.log(`Current userId: ${currentUserId}\n`);
    return;
  }
  currentUserId = userId;
  console.log(`userId set to ${currentUserId}\n`);
};

const main = async () => {
  printBanner();
  printHelp();

  while (true) {
    const raw = (await rl.question("> ")).trim();
    if (!raw) continue;

    const [command, ...rest] = raw.split(/\s+/);
    const remainder = raw.slice(command.length).trim();

    try {
      switch (command.toLowerCase()) {
        case "help":
          printHelp();
          break;
        case "status":
          showStatus();
          break;
        case "register":
          await registerAgent();
          break;
        case "chat":
          await chatWithAgent(remainder);
          break;
        case "connect":
          await startGoogleOAuth(remainder);
          break;
        case "thread":
          setThread(rest[0]);
          break;
        case "user":
          setUser(rest[0]);
          break;
        case "exit":
        case "quit":
          console.log("Bye!");
          rl.close();
          return;
        default:
          console.log(`Unknown command: ${command}`);
          printHelp();
      }
    } catch (error) {
      console.error(
        `\n${command} failed: ${(error as Error).message || error}\n`
      );
    }
  }
};

main().catch((error) => {
  console.error(`Fatal error: ${error?.message ?? error}`);
  rl.close();
  process.exit(1);
});
