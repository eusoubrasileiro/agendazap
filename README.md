# LangGraph Agent – Calendar Harness

This repo is a stripped-down playground for the SaaS AI Agent Calendar project. It bundles a minimal Express backend, a LangGraph-powered assistant, and the Google Calendar OAuth flow so we can debug everything locally before wiring the full-stack app. The Node.js REPL client (instead of a browser UI) is intentionall for fast testing and Cloudflare on `your-domain.example` is only needed to validate the OAuth redirect.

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

There is no bundled frontend; the “client” is a Node REPL runner we can iterate on terminal. That will eventually live alongside this backend so we can add unit/perf tests against a realistic stack.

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
   - `BASE_URL` should match whatever domain Cloudflare exposes (default is the same `your-domain.example`). 

The startup log will summarise which values are present so you can confirm everything is wired before hitting the endpoints.

## Install & Run

```bash
npm install
npm run dev         # hot-reload backend via tsx watch
```

Alternative scripts:

- `npm start` – one-off run (tsx without watch).
- `npm run debug` – same as `npm run dev` but starts with the Node inspector for VS Code breakpoints.
- VS Code launch: `LangGraph Agent (tsx direct bin)` reads `.env` automatically.

The server listens on `BACKEND_PORT` (defaults to `3000`) and logs helpful endpoint URLs at startup.

## Expose with Cloudflared

We skip Caddy for this mini setup—Cloudflared forwards traffic straight to the Express server.

1. Update your Cloudflare tunnel so the hostname `your-domain.example` points to `http://localhost:3000`. Example snippet:

   ```yaml
   ingress:
     - hostname: your-domain.example
       service: http://localhost:3000
     - service: http_status:404
   ```

2. Run the tunnel: `cloudflared tunnel run <TUNNEL_NAME>`.
3. Keep `npm run dev` running so requests hitting the public hostname reach the local API.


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

Creates a thread configuration, builds the dynamic system prompt, and stores it in-memory under `<client_id>-<agent_id>`.

### Chat with the agent

```
POST /api/agent/chat
{
  "thread_id": "demo-client-calendar-01",
  "message": "Quais horarios temos na sexta?"
}
```

The route retrieves the stored prompt, invokes the LangGraph agent, and returns the latest AI message.

### Google OAuth

1. Frontend (here our REPL) hits `/api/google/connect?userId=<tenant-user>`.
2. The app redirects to Google’s consent screen using the credentials from `.env`.
3. Google calls back to `/api/google/callback`. Tokens are merged into the in-memory store and responds with a success message.

Token persistence is intentionally ephemeral here; swap the map for Redis/Postgres when we move this code back into the full SaaS project.

## Roadmap & Testing Hooks

- Build the Node REPL client that will drive the OAuth/authenticated flows without a browser.
- Add unit/integration tests around `registerAgentRoutes` and `registerGoogleOAuthRoutes` to ensure config validation stays tight.
- Reintroduce calendar tool bindings inside `src/langchain/agent.ts` once Google Calendar helpers are finalised.

This harness keeps the feedback loop tight so we can validate OAuth, LangGraph behaviour, and Cloudflare routing before promoting changes to the main `saas-ai-agent-calendar` repository.
