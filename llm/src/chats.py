import os
from typing import Literal

import httpx
from pydantic import TypeAdapter

from models import ChatMessageResponse, ChatResponse, ToolEvent


backend_url = os.getenv("BACKEND_URL", "http://backend:8080").rstrip("/")
chat_list = TypeAdapter(list[ChatResponse])
message_list = TypeAdapter(list[ChatMessageResponse])


async def _read(path: str, access_token: str) -> bytes:
    async with httpx.AsyncClient(timeout=8) as client:
        response = await client.get(
            f"{backend_url}/api/chats{path}",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        response.raise_for_status()
        return response.content


async def list_chats(access_token: str) -> list[ChatResponse]:
    return chat_list.validate_json(await _read("", access_token))


async def list_messages(chat_id: int, access_token: str) -> list[ChatMessageResponse]:
    return message_list.validate_json(await _read(f"/{chat_id}/messages", access_token))


async def append_message(
    chat_id: int,
    access_token: str,
    role: Literal["user", "assistant"],
    content: str,
    matches: list[dict] | None = None,
    tool: ToolEvent | None = None,
) -> ChatMessageResponse:
    async with httpx.AsyncClient(timeout=8) as client:
        response = await client.post(
            f"{backend_url}/api/chats/{chat_id}/messages",
            headers={"Authorization": f"Bearer {access_token}"},
            json={"role": role, "content": content, "matches": matches,
                  "tool": tool.model_dump() if tool else None},
        )
        response.raise_for_status()
        return ChatMessageResponse.model_validate_json(response.content)
