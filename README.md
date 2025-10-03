#### LangGraph Agent (Tiny - Web Search)

A simple LangGraph agent that can perform web searches using the TavilySearchResults tool. It uses a deterministic model configuration (temperature 0) for consistent responses.


**Note:** To use the TavilySearchResults tool, you need to sign up for a free account on [Tavily](https://tavily.com/) and obtain an API key. Other search tools available include SerpAPI, GoogleCustomSearch, BingSearch, and DuckDuckGoSearch.

To run it set your OpenAI API key in the environment variable `OPENAI_API_KEY` and your Tavily API key in `TAVILY_API_KEY`. Then execute the script with Node.js:

```bash
OPENAI_API_KEY=your_openai_api_key TAVILY_API_KEY=your_tavily_api_key npx tsx agent.mts
```




