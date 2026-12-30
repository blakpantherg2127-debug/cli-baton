- **Agents name the day of a reset, and API agents their proper names** (`test/app-view.test.js`): a 7-day
  limit said "resets 11:00 PM" without the day. A reset that isn't today now says it ("resets Fri 11:00 PM"),
  on the agents list and in the headline. `gemini-api`, `deepseek`, `ollama` and `openai-compatible` show as
  Gemini API, DeepSeek, Ollama and OpenAI-compatible API.
