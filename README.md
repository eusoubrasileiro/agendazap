#### LangGraph Agent (Tiny - Web Search)

A simple LangGraph agent that can perform web searches using the TavilySearchResults tool. It uses a deterministic model configuration (temperature 0) for consistent responses.


**Note:** To use the TavilySearchResults tool, you need to sign up for a free account on [Tavily](https://tavily.com/) and obtain an API key. Other search tools available include SerpAPI, GoogleCustomSearch, BingSearch, and DuckDuckGoSearch.

To run rename .env.example to .env file and fill in your API keys. Then execute the script with Node.js:

```bash
npx tsx agent.mts
```

#### Research on model costs

**Why I dropped gpt-5-nano**: That's a very new model, and above all, it's a reasoning model. The input and output tokens are "suposely" the cheapest of all. BUT it always performs reasoning, that counts as output tokens. The reasoning is often an absurd amount of tokens.
Despite the parameters to control verbosity and reasoning effort, the model ALWAYS generates lots of reasoning tokens. 
Hence the cost of using gpt-5-nano is unpredictable and, on all tests, higher than using a more "expensive" model like gpt-4.1-nano or mini.


