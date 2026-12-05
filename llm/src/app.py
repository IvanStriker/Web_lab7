import json
import os
from collections.abc import AsyncGenerator
from contextlib import aclosing
from typing import Annotated

import httpx
from fastapi import FastAPI, HTTPException, Security
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from langfuse.langchain import CallbackHandler
from openai import APIStatusError, APITimeoutError, OpenAIError

from agents_settings import get_llm, langfuse_lifespan
from chat_agent import SearchContext, model_messages, stream_agent
from chats import append_message, list_messages
from models import ChatMessageResponse, ChatRequest, PromptRequest


app = FastAPI(lifespan=langfuse_lifespan)
bearer = HTTPBearer(auto_error=False)
node_url = os.getenv("JOURNAL_PROXY_URL", "http://node:8000").rstrip("/")
ndjson = "application/x-ndjson"


@app.post("/rag/chat")
async def chat(
    request: ChatRequest,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Security(bearer)],
) -> StreamingResponse:
    if credentials is None:
        raise HTTPException(401, "Требуется авторизация", headers={"WWW-Authenticate": "Bearer"})

    token = credentials.credentials
    try:
        # Load the previous turns before appending the new prompt, so it reaches the model once.
        history = await list_messages(request.chat_id, token) if request.llm else []
        user_message = await append_message(request.chat_id, token, "user", request.message)
    except httpx.HTTPStatusError as error:
        status = error.response.status_code
        if status == 401:
            raise HTTPException(401, "Токен недействителен или истёк", headers={"WWW-Authenticate": "Bearer"}) from error
        if status == 404:
            raise HTTPException(404, "Чат не найден") from error
        if status == 403:
            raise HTTPException(403, "Чат недоступен") from error
        if status == 400:
            raise HTTPException(400, "Некорректное сообщение чата") from error
        raise HTTPException(502, "Не удалось подготовить сообщение чата") from error
    except httpx.TimeoutException as error:
        raise HTTPException(504, "Сервис чата не ответил вовремя") from error
    except (httpx.RequestError, ValueError) as error:
        raise HTTPException(502, "Не удалось подготовить сообщение чата") from error

    if request.llm:
        messages = model_messages(history, request.message)
        events = stream_agent(SearchContext(request.chat_id, token, node_url + "/mcp", request.k), messages)
    else:
        events = stream_search(request, token)

    return StreamingResponse(
        encode_stream(save_reply(events, user_message, request, token)), media_type=ndjson,
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


async def save_reply(
    events: AsyncGenerator[dict, None],
    user_message: ChatMessageResponse,
    request: ChatRequest,
    token: str,
) -> AsyncGenerator[dict, None]:
    yield {"type": "saved", "message": user_message.model_dump(mode="json")}
    parts: list[str] = []
    matches: list[dict] = []
    async with aclosing(events):
        async for event in events:
            if event["type"] == "delta":
                parts.append(event["text"])
            elif event["type"] == "match":
                matches.append(event["match"])
            elif event["type"] == "saved" and event["message"]["tool"]["phase"] == "call":
                parts.clear()
            yield event

    content = "".join(parts) if request.llm else search_history_text(matches)
    try:
        saved = await append_message(
            request.chat_id, token, "assistant", content, None if request.llm else matches,
        )
    except (httpx.HTTPError, ValueError) as error:
        raise HTTPException(502, "Ответ получен, но сохранить его не удалось") from error
    yield {"type": "saved", "message": saved.model_dump(mode="json")}


def search_history_text(matches: list[dict]) -> str:
    if not matches:
        return "Совпадений нет."
    cards = []
    for match in matches:
        texts = [match["text"]]
        texts.extend(reply["text"] for reply in match.get("replies", []))
        texts.extend(message["text"] for message in match.get("following", []))
        cards.append("\n".join(texts))
    return "Результаты поиска:\n\n" + "\n\n".join(cards)


async def encode_stream(events: AsyncGenerator[dict, None]) -> AsyncGenerator[str, None]:
    def line(event: dict) -> str:
        return json.dumps(event, ensure_ascii=False) + "\n"

    try:
        async with aclosing(events):
            async for event in events:
                yield line(event)
        yield line({"type": "done"})
    except HTTPException as error:
        yield line({"type": "error", "message": error.detail})
    except (httpx.TimeoutException, APITimeoutError, TimeoutError):
        yield line({"type": "error", "message": "Сервис чата не ответил вовремя"})
    except (httpx.HTTPError, OpenAIError, ValueError):
        yield line({"type": "error", "message": "Не удалось получить ответ"})


async def stream_search(request: ChatRequest, token: str) -> AsyncGenerator[dict, None]:
    async with httpx.AsyncClient(timeout=110) as client:
        async with client.stream(
            "POST", f"{node_url}/rag/search",
            json={"query": request.message, "k": request.k},
            headers={"Authorization": f"Bearer {token}", "Accept": ndjson},
        ) as response:
            response.raise_for_status()
            async for line in response.aiter_lines():
                if not line:
                    continue
                event = json.loads(line)
                event_type = event.get("type") if isinstance(event, dict) else None
                if event_type == "done":
                    return
                if event_type == "error":
                    raise HTTPException(502, event.get("message", "Ошибка поиска"))
                if event_type not in ("status", "match"):
                    raise ValueError("Unexpected search event")
                yield event

    raise HTTPException(502, "Поток поиска оборвался")


@app.post("/")
async def index(request: PromptRequest):
    async def event_generator():
        try:
            async for chunk in get_llm().astream(request.prompt, config={"callbacks": [CallbackHandler()]}):
                if chunk.content:
                    yield chunk.content
        except APIStatusError as e:
            yield f"\n[ERROR {e.status_code}]: {e.response.text}"

    return StreamingResponse(event_generator(), media_type="text/plain")
