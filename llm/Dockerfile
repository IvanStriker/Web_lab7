FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim

WORKDIR /llm

COPY pyproject.toml uv.lock .python-version ./

RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-install-project --no-dev

COPY ./src ./src

ENTRYPOINT ["uv", "run", "--no-sync", "--directory", "src", "uvicorn", "app:app"]

CMD ["--host", "0.0.0.0", "--port", "80", "--workers", "3"]