> Original setup notes (October 2025). Hostnames, keys and credentials in them are placeholders; the real values were removed from every revision in 2026.

# LangGraph Agent - Calendar Harness

This repo is a stripped-down playground for the SaaS AI Agent Calendar project. It bundles a minimal Express backend, a LangGraph-powered assistant, and the Google Calendar OAuth flow so we can debug everything locally before wiring the full-stack app. The Node.js REPL client replaces the browser UI so we can iterate quickly; Cloudflare on `your-domain.example` is only needed when you want to validate the hosted OAuth redirect.

## Architecture

- **Backend** (`src/main.ts`)  
  Express server with CORS + JSON middleware. Registers the agent endpoints (`/api/agent/register`, `/api/agent/chat`, `/api/agent/calendar`) and the Google OAuth flow.
- **LangGraph agent** (`src/langchain/agent.ts`)  
  Wraps `ChatOpenAI` with the LangChain v1.0 `createAgent` API, context window trimming middleware, and an in-memory `MemorySaver`.
- **Configuration** (`src/langchain/setup.ts`)  
  Loads `.env`, prints the startup config, and centralises the model/cost parameters consumed by the agent.
- **OAuth routes** (`src/routes/google-oauth.ts`)  
  Starts the consent flow, exchanges codes for tokens keyed by `owner_id`, and keeps them in a simple file store while we iterate.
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

### Register an agent (create config)

POST `/api/agent/register`

Body:
{
  "owner_id": "demo-owner",
  "agent_id": "calendar-01",
  "business": {
    "name": "Espaço Elegance",
    "businessType": "salão",
    "businessHours": { "start": "09:00", "end": "18:00", "days": ["segunda", "terça", "quarta", "quinta", "sexta"] },
    "services": [ { "name": "Corte Feminino", "duration": 60, "price": 80 } ],
    "integrations": { "googleCalendar": { "connected": false } }
  }
}

Response:
{ "agent_config_id": "demo-owner:calendar-01" }

Stores the configuration in-memory (and `server-agents.json`) keyed by `agent_config_id = owner_id:agent_id`.

### Chat with the agent (per-customer thread)

POST `/api/agent/chat`

Body:
{
  "agent_config_id": "demo-owner:calendar-01",
  "customer_id": "customer-123",
  "message": "Quais horários temos na sexta?"
}

Response:
{ "agent_config_id": "demo-owner:calendar-01", "thread_id": "demo-owner:calendar-01:customer-123", "response": "..." }

The agent uses `thread_id = agent_config_id:customer_id` for checkpointer state + token usage.

### Select a Google Calendar for the agent

POST `/api/agent/calendar`

Body:
{
  "agent_config_id": "demo-owner:calendar-01",
  "owner_id": "demo-owner",
  "calendar_id": "primary",
  "calendar_name": "Espaço Elegance"
}

Persists the calendar choice into `server-agents.json`. Google OAuth tokens are keyed by `owner_id` in `.server-google-tokens.json`.

### Google OAuth

1. In the client REPL, choose “Register Google OAuth” and set `owner_id` (defaults via env). The CLI prints the Google consent URL.
2. Paste that URL in a browser. Google uses the credentials from `.env` and returns to `https://your-domain.example/api/google/callback`.
3. The backend exchanges the code and stores tokens in `.server-google-tokens.json` keyed by `owner_id` (dev store).

Token persistence is intentionally ephemeral here; swap the map for Redis/Postgres when we move this code back into the full SaaS project.

## CLI Workflow

- `register` - prompts for owner_id + agent_id + business data, calls `/api/agent/register`, and stores the `agent_config_id`.
- `chat` - prompts for a `customer_id`, chats with the agent; type `exit` to leave the loop.
- `connect` - runs Google OAuth for `owner_id` and prints the consent URL. Tokens are stored by the backend.
- `calendar` - lists calendars for `owner_id` and saves the chosen one for this agent config.
- `status` - quick summary of `agent_config_id` and `owner_id`.

The CLI persists only `agent_config_id` and `owner_id` to `.langgraph-client-state.json`. Selected calendar and Google OAuth tokens are saved by the backend (`server-agents.json` and `.server-google-tokens.json`).

Launch `npm run client` and use the arrow keys/enter to pick an action; the CLI will prompt for any required fields.

## Roadmap & Testing Hooks

- Add unit/integration tests around `registerAgentRoutes` and `registerGoogleOAuthRoutes` to ensure config validation stays tight.
- Reintroduce calendar tool bindings inside `src/langchain/agent.ts` once Google Calendar helpers are finalised.
- Add smoke tests that run the CLI in CI against mocked HTTP responses.

This harness keeps the feedback loop tight so we can validate OAuth, LangGraph behaviour, and Cloudflare routing before promoting changes to the main `saas-ai-agent-calendar` repository.

## Calendar Tools – Availability Design

The `proximos_horarios_disponiveis` tool computes available start times given a date range and service duration.

- Event-only buffer: The configured `booking.bufferMinutes` is applied around existing calendar events only. It is not enforced against business-hours boundaries or lunch boundaries. Default is `0` (cleanup/prep assumed inside service duration). This matches typical salon scheduling expectations.
- Business hours and lunch: The business day window (e.g., 09:00–18:00) is respected; lunch is treated as a blocked interval (e.g., 12:00–13:00). No extra padding is added by default.
- Grid alignment: Start times align to the least common multiple of `slotSizeMinutes` and the service duration (e.g., 15 and 60 → 60-minute grid).
- Min notice: The earliest returned slot respects `booking.minNoticeMinutes` from “now”.
- Max advance: The search window is clipped to `booking.maxAdvanceDays`.
- Result cap: Returns at most `LIMIT_TOOL_RESULTS` time slots, ordered from earliest to latest.

### Clear, agent-friendly messages

To help the assistant decide and explain next steps, the tool adds short headers when relevant:

- Hoje após o expediente: “Hoje o expediente já terminou.” e mostra sugestões para o próximo dia útil.
- Antes de abrir: “Ainda não abrimos (funcionamento HH:mm–HH:mm).”
- Dia fora de funcionamento: “Esse dia (cccc) não faz parte dos dias de funcionamento (Dias: seg, ter, …).”
- Janela acima do limite: “Período ajustado ao limite de antecedência (X dias).”
- Sem horários: “Sem horários disponíveis no período.” (ou orientação quando todos os dias do intervalo são fora de funcionamento).

Quando as sugestões estão em um dia diferente do solicitado (por exemplo, pedido feito depois do expediente ou em um sábado), a lista inclui a data e o cabeçalho indica explicitamente “Sugestões para dd/MM:”.

### Rolling rules

- Pedidos para um dia sem expediente (ex.: sábado) rolam para o próximo dia útil permitido.
- Pedidos para “hoje” após o horário de fechamento rolam para o próximo dia útil.
- Em consultas multi-dia, o intervalo é iterado dia-a-dia respeitando os dias permitidos até atingir o limite configurado.

### Configuration knobs

- `BUSINESS_TIMEZONE` (default: `America/Sao_Paulo`) controla o fuso utilizado pelo motor.
- `LIMIT_TOOL_RESULTS` (default: `25`) define o limite máximo de itens retornados por ferramentas (ex.: horários disponíveis e listagem de agendamentos), evitando consumo excessivo de tokens enquanto mantém cobertura suficiente do dia para serviços curtos.

### Service-driven durations

Ferramentas recebem o nome do serviço (campo `service`) para determinar a duração do agendamento:

- A duração é derivada automaticamente da lista configurada em `business.services`.
- Em caso de nome desconhecido, a resposta inclui sugestões de serviços semelhantes.
- Isso reduz erros do agente, já que a escolha se limita a um conjunto conhecido de serviços.
