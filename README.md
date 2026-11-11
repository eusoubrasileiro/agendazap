# AgendaZap agent (October 2025)
An appointment-booking agent on Google Calendar, written by hand between 3 and 30 October 2025 with LangChain JS 1.0 `createAgent`: five calendar tools (free slots, list, book, reschedule, cancel), per-customer ownership checks, and a terminal CLI that drives the agent.
The 79 original commits keep their dates. One of them, "feat: Codex add LangGraph Client REPL and health check endpoint", scaffolded the CLI with a coding assistant; the CLI was then reworked by hand, and nothing under `src/langchain/` (the agent and its tools) traces to that commit.
Archived early work, kept for reference only: it needs an OpenAI key, a Google OAuth client and the backend running, so it is not meant to run as-is. `test/` exercises the availability engine against a fake calendar.
What came after, outside this history: an agent-written pilot, and this tool design carried over to a later product.
In 2026 two API keys, a private hostname and a local database credential were replaced with placeholders in every revision, and this README and the MIT licence were added in one labelled commit; the original setup notes are in `NOTES-2025.md`.
