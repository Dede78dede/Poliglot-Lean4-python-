# Dedicated Heron Runner Container (Polyglot Code Studio — Phase 10.8)
# Heron Linter and Refactoring engine for Lean 4 (Codeberg: wvhulle/heron)
# Requires Lean v4.31.0 with build-time Lake pre-compilation for offline execution

FROM python:3.12-slim AS heron-base

ENV DEBIAN_FRONTEND=noninteractive
ENV ELAN_HOME=/opt/elan
ENV PATH="/home/heron/.local/bin:/opt/elan/bin:${PATH}"
ENV PYTHONUNBUFFERED=1
ARG HERON_REV=v0.1.0

# 1. System prerequisites, build tools
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    git \
    ca-certificates \
    build-essential \
    libgmp-dev \
    && rm -rf /var/lib/apt/lists/*

# 2. Install Elan and pin Lean v4.31.0
RUN curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --default-toolchain none && \
    elan toolchain install leanprover/lean4:v4.31.0 && \
    elan default leanprover/lean4:v4.31.0

# 3. Provision non-root user and pre-build pinned Heron dependency offline
RUN groupadd --system --gid 1001 heron && \
    useradd --system --uid 1001 --gid heron --home-dir /home/heron --create-home heron && \
    mkdir -p /opt/heron_workspace && \
    chown -R heron:heron /opt/elan /opt/heron_workspace /home/heron

USER heron
ENV HOME=/home/heron
WORKDIR /opt/heron_workspace

RUN printf '%s\n' \
    'import Lake' \
    'open Lake DSL' \
    '' \
    'package «heron_project» where' \
    '  leanOptions := #[⟨`autoImplicit, false⟩]' \
    '' \
    "require heron from git \"https://codeberg.org/wvhulle/heron.git\" @ \"${HERON_REV}\"" \
    '' \
    '@[default_target]' \
    'lean_lib «HeronProject» where' > lakefile.lean && \
    lake update && \
    lake build

EXPOSE 8086

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD lean --version | grep -q "4.31.0" || exit 1

CMD ["lean", "--server", "--port", "8086"]
