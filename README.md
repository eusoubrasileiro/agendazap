#### LangGraph Agent (Tiny - Web Search)

A multi-tenant LangGraph agent server with RESTful API for managing conversational AI agents. The server supports agent configuration and stateful conversations with persistent thread management.

**Features:**
- **Agent Registration**: Create customized agents with business-specific context (name, type, services, hours)
- **Thread-based Conversations**: Maintains conversation history per client-agent pair using thread IDs
- **In-memory Configuration Store**: Fast agent configuration lookup (future: PostgreSQL migration planned)
- **Template Based System Prompt**: Dynamically creates system prompts based on business parameters

**API Endpoints:**
- `POST /api/agent/register` - Register a new agent configuration with business details
- `POST /api/agent/chat` - Send messages to configured agents and receive AI responses

Implementation in `server.ts` using Express.js and LangGraph. 

Run the server with:

```bash
npx tsx server.ts
```

A basic REPL for testing purposes is provided in `agent.mts`, but before must uncomment the last lines then run with:

```bash
npx tsx agent.mts
```

#### Research on model costs

**Why I dropped gpt-5-nano**: That's a very new model, and above all, it's a reasoning model. The input and output tokens are "suposely" the cheapest of all. BUT it always performs reasoning, that counts as output tokens. The reasoning is often an absurd amount of tokens.
Despite the parameters to control verbosity and reasoning effort, the model ALWAYS generates lots of reasoning tokens. 
Hence the cost of using gpt-5-nano is unpredictable and, on all tests, higher than using a more "expensive" model like gpt-4.1-nano or mini.


