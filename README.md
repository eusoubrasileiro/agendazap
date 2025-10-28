# LangGraph Agent - Calendar Harness

This repo is a stripped-down playground for the SaaS AI Agent Calendar project. It bundles a minimal Express backend, a LangGraph-powered assistant, and the Google Calendar OAuth flow so we can debug everything locally before wiring the full-stack app. The Node.js REPL client replaces the browser UI so we can iterate quickly; Cloudflare on `your-domain.example` is only needed when you want to validate the hosted OAuth redirect.

## Architecture

- **Backend** (`src/main.ts`)  
  Express server with CORS + JSON middleware. Registers the agent endpoints (`/api/agent/register`, `/api/agent/chat`) and the Google OAuth flow.
- **LangGraph agent** (`src/langchain/agent.ts`)  
  Wraps `ChatOpenAI` with the LangChain v1.0 `createAgent` API, context window trimming middleware, and an in-memory `MemorySaver`.
- **Configuration** (`src/langchain/setup.ts`)  
  Loads `.env`, prints the startup config, and centralises the model/cost parameters consumed by the agent.
- **OAuth routes** (`src/routes/google-oauth.ts`)  
  Starts the consent flow, exchanges codes for tokens, and keeps them in-memory (per user) while we iterate.
- **Logging** (`src/logger.ts`)  
  Winston logger streaming to stdout and `agent-error.log`.
- **Client REPL** (`src/cli/client.ts`)  
  Terminal interface that registers agents, chats, and boots the Google OAuth flow without a browser.

There is no bundled frontend; the CLI is the only “client” while we build automated and manual tests against the backend.

## Prerequisites

- Node.js 20+ and npm.
- VS Code with the included launch config.
- `cloudflared` installed and authenticated with your Cloudflare account.
- Google Cloud project with OAuth credentials authorised for `https://your-domain.example/api/google/callback`.
- OpenAI API key (or compatible endpoint) for the selected model.

## Environment Setup

1. Copy `.env.example` to `.env`.
2. Populate the following keys:  
   - `OPENAI_API_KEY`, `MODEL_NAME`, temperature, token caps as needed.  
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`. Use the production-ready domain (`https://your-domain.example/api/google/callback`) so Google recognises the request.  
   - `BASE_URL` should match whatever domain Cloudflare exposes (default is the same `your-domain.example`). Comment it out to fall back to `http://localhost`.

The startup log will summarise which values are present so you can confirm everything is wired before hitting the endpoints.

## Install & Run

```bash
npm install
npm run dev         # hot-reload backend via tsx watch
```

Alternative scripts:

- `npm start` - one-off run (tsx without watch).
- `npm run debug` - same as `npm run dev` but starts with the Node inspector for VS Code breakpoints.
- `npm run client` - launch the CLI against the running backend.
- `npm run client:watch` - hot-reload the CLI.
- VS Code launch: `LangGraph Agent (tsx direct bin)` reads `.env` automatically.
- VS Code compound: `Debug Server + Client` starts both the API and CLI under the debugger.

The server listens on `BACKEND_PORT` (defaults to `3000`) and logs helpful endpoint URLs at startup.

## Expose with Cloudflared

We skip Caddy for this mini setup—Cloudflared forwards traffic straight to the Express server.

1. Update your Cloudflare tunnel so the hostname `your-domain.example` points to `http://localhost:3000`. NOTE: can't use another subdomain level otherwise cloudflare free won't generate a certificate for it (like `your-domain.example` won't work). Example snippet:

   ```yaml
   ingress:
     - hostname: your-domain.example
       service: http://localhost:3000
     - service: http_status:404
   ```

2. Run the tunnel: `cloudflared tunnel run <TUNNEL_NAME>`.
3. Keep `npm run dev` running so requests hitting the public hostname reach the local API.
4. In another terminal, run `npm run client` (or the combined VS Code debug compound) and use the commands below.


## API Walkthrough

### Register an agent

```
POST /api/agent/register
{
  "client_id": "demo-client",
  "agent_id": "calendar-01",
  "business_type": "salao de beleza",
  "business_name": "Espaco Elegance",
  "business_hours": ["segunda a sabado das 09:00 as 18:00"],
  "services": ["Corte", "Manicure"]
}
```

Creates a thread configuration and stores it in-memory under `<client_id>-<agent_id>`. The system prompt is rendered dynamically on each chat request to keep the date current.

### Chat with the agent

```
POST /api/agent/chat
{
  "thread_id": "demo-client-calendar-01",
  "message": "Quais horarios temos na sexta?"
}
```

The route re-renders the system prompt with the current date, invokes the LangGraph agent, and returns the latest AI message.

### Select a Google Calendar for the agent

```
POST /api/agent/calendar
{
  "thread_id": "demo-client-calendar-01",
  "userId": "demo-user",
  "calendar_id": "primary",
  "calendar_name": "Espaco Elegance",
  "calendar_primary": true
}
```

Persists the calendar choice (and associated userId) into `server-agents.json` so LangGraph tools can access the right agenda.

### Google OAuth

1. In the client REPL, run `connect <userId>` (defaults to `demo-user`). The CLI prints the Google consent URL.
2. Paste that URL in a browser. Google uses the credentials from `.env` and returns to `https://your-domain.example/api/google/callback`.
3. The backend exchanges the code and stores tokens in `.server-google-tokens.json` (dev store).

Token persistence is intentionally ephemeral here; swap the map for Redis/Postgres when we move this code back into the full SaaS project.

## CLI Workflow

- `register` - prompts for the agent metadata, calls `/api/agent/register`, and stores the `thread_id`.
- `chat [message]` - chats with the active agent; type `exit` to leave the loop.
- `connect [userId]` - runs Google OAuth (shown in the menu as “Register Google OAuth”) and prints the consent URL. Tokens are stored by the backend.
- `calendar` - fetches the user’s calendars and saves the chosen one for agent tools.
- `status` - quick summary of the current configuration.

The CLI persists only `threadId` and `userId` to `.langgraph-client-state.json`. Selected calendar and Google OAuth tokens are saved by the backend (`server-agents.json` and `.server-google-tokens.json`).

Launch `npm run client` and use the arrow keys/enter to pick an action; the CLI will prompt for any required fields.

## Roadmap & Testing Hooks

- Add unit/integration tests around `registerAgentRoutes` and `registerGoogleOAuthRoutes` to ensure config validation stays tight.
- Reintroduce calendar tool bindings inside `src/langchain/agent.ts` once Google Calendar helpers are finalised.
- Add smoke tests that run the CLI in CI against mocked HTTP responses.

This harness keeps the feedback loop tight so we can validate OAuth, LangGraph behaviour, and Cloudflare routing before promoting changes to the main `saas-ai-agent-calendar` repository.
