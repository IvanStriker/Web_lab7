from contextlib import asynccontextmanager
from functools import lru_cache
from fastapi import FastAPI
from langchain_openai import ChatOpenAI
from langfuse import get_client

import os

@asynccontextmanager
async def langfuse_lifespan(app: FastAPI):
    yield
    get_client().shutdown()


@lru_cache(maxsize=2)
def get_llm(*, chat: bool = False):
    model = os.getenv("AI_MODEL")
    reasoning_effort = os.getenv("AI_REASONING_EFFORT") or None
    if reasoning_effort is None and chat and model == "@cf/qwen/qwen3.8-27b":
        reasoning_effort = "low"

    return ChatOpenAI(
        base_url=os.getenv("OPEN_AI_BASE_URL"),
        model=model,
        reasoning_effort=reasoning_effort,
        api_key=os.getenv("API_KEY"),
        use_responses_api=False,
        streaming=True,
        timeout=40.0,
        max_retries=1,
    )
