from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StrictBool, StringConstraints


class PromptRequest(BaseModel):
    prompt: str


class ChatRequest(BaseModel):
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]
    chat_id: Annotated[int, Field(strict=True, gt=0, le=2**63 - 1)]
    llm: StrictBool
    k: Literal[3, 5, 10] = 5


class ChatResponse(BaseModel):
    id: int
    name: str | None = None
    createdAt: datetime


class ToolEvent(BaseModel):
    phase: Literal["call", "result"]
    callId: str
    batchId: str
    query: str
    name: Literal["rag_search", "rag_message_context"] | None = None
    arguments: dict | None = None


class ChatMessageResponse(BaseModel):
    id: int
    role: Literal["user", "assistant"]
    content: str
    createdAt: datetime
    matches: list[dict] | None = None
    tool: ToolEvent | None = None
