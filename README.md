#### LangGraph Agent (Tiny - Web Search)

A simple LangGraph agent that can perform web searches using the TavilySearchResults tool. It uses a deterministic model configuration (temperature 0) for consistent responses.


**Note:** To use the TavilySearchResults tool, you need to sign up for a free account on [Tavily](https://tavily.com/) and obtain an API key. Other search tools available include SerpAPI, GoogleCustomSearch, BingSearch, and DuckDuckGoSearch.

To run rename .env.example to .env file and fill in your API keys. Then execute the script with Node.js:

```bash
npx tsx agent.mts
```




