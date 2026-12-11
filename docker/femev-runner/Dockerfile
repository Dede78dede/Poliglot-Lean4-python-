# FEMEV Runner with lean-beam Speculative Tactic Execution (Polyglot Code Studio)
# Isolated runtime for 6-kernel paranoid verification & lean-beam runner daemon

FROM node:22-slim AS node-runtime

FROM ubuntu:22.04 AS femev-runner

ENV DEBIAN_FRONTEND=noninteractive
ENV ELAN_HOME=/opt/elan
ENV PATH="/home/femevrunner/.local/bin:/opt/elan/bin:${PATH}"
ENV BEAM_INSTALL_ROOT=/home/femevrunner/.local/share/beam

# 1. Install system prerequisites and build essentials
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    git \
    ca-certificates \
    build-essential \
    pkg-config \
    libgmp-dev \
    && rm -rf /var/lib/apt/lists/*

# 2. Provide clean Node 22 runtime binary
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node

# 3. Install Elan and pre-install validated Lean toolchains (v4.34.0-rc1 + v4.35.0)
RUN curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --default-toolchain none && \
    elan toolchain install leanprover/lean4:v4.34.0-rc1 && \
    elan toolchain install leanprover/lean4:v4.35.0 && \
    elan default leanprover/lean4:v4.35.0

# 4. Provision dedicated non-root user and install lean-beam via official installer
RUN groupadd --system --gid 1001 femevrunner && \
    useradd --system --uid 1001 --gid femevrunner --home-dir /home/femevrunner --create-home --shell /bin/bash femevrunner && \
    mkdir -p /home/femevrunner/.local/bin /home/femevrunner/.local/share/beam /workspace && \
    chown -R femevrunner:femevrunner /home/femevrunner /opt/elan /workspace

USER femevrunner
ENV HOME=/home/femevrunner
WORKDIR /workspace

RUN curl -sSfL https://raw.githubusercontent.com/leanprover/lean-beam/main/scripts/install-beam.sh | sh

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -sf http://127.0.0.1:8080/readyz | grep -q '"smokeBuildPassed":true' || exit 1

COPY --chown=femevrunner:femevrunner server.mjs /workspace/server.mjs

CMD ["node", "/workspace/server.mjs"]
