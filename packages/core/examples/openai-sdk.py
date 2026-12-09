# Point the official OpenAI SDK at `npx cli-baton serve`:
#   pip install openai ; CLI_BATON_TOKEN=$(npx cli-baton token) python examples/openai-sdk.py
import os
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:4100/v1", api_key=os.environ["CLI_BATON_TOKEN"])
r = client.chat.completions.create(model="best", messages=[{"role": "user", "content": "One sentence on why quotas exist."}],
                                   extra_body={"x_session_id": "py-demo"})
print(r.choices[0].message.content)
