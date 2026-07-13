FROM ghcr.io/astral-sh/uv:0.11.2 AS uv

FROM node:22-bookworm-slim

LABEL org.opencontainers.image.title="PULSEGRID"
LABEL org.opencontainers.image.description="Local-first browser DJ mixing studio with bass-set-maker analysis"
LABEL org.opencontainers.image.source="https://github.com/ysy-ym/pulsegrid"

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy \
    PULSEGRID_HOST=0.0.0.0 \
    PULSEGRID_PORT=4173 \
    PULSEGRID_PYTHON=/app/.venv/bin/python \
    PULSEGRID_DATA_DIR=/app/data

COPY --from=uv /uv /uvx /bin/

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        ffmpeg \
        libsndfile1 \
        python3 \
        python3-venv \
        rubberband-cli \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev \
    && uv cache clean

COPY package.json ./
COPY digital-mixer/ ./digital-mixer/
COPY skills/ ./skills/
COPY scripts/docker-entrypoint.sh ./scripts/docker-entrypoint.sh

RUN chmod +x scripts/docker-entrypoint.sh \
    && mkdir -p /app/data/jobs \
    && chown -R node:node /app/data

USER node

EXPOSE 4173
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:4173/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

ENTRYPOINT ["./scripts/docker-entrypoint.sh"]
