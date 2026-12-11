# Multi-Toolchain Lean 4 Runner (Polyglot Code Studio)
# Isolated runtime: designed to execute on internal Docker network (zero outbound network)

FROM node:22-slim AS node-runtime

FROM ubuntu:22.04 AS runner-base

ENV DEBIAN_FRONTEND=noninteractive
ENV ELAN_HOME=/opt/elan
ENV PATH="/opt/elan/bin:${PATH}"

# 1. Install system prerequisites and build essentials
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    git \
    ca-certificates \
    build-essential \
    pkg-config \
    libgmp-dev \
    && rm -rf /var/lib/apt/lists/*

# 2. Provide clean Node 22 runtime binary without legacy Ubuntu apt nodejs
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node

# 3. Install Elan (Lean toolchain manager)
RUN curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --default-toolchain none

# 4. Pre-install all 8 toolchains matching AVAILABLE_LEAN_TOOLCHAINS in toolchain-policy.ts
# CRITICAL: Containers execute with --internal=true and cannot fetch toolchains at runtime
RUN elan toolchain install leanprover/lean4:v4.28.0 && \
    elan toolchain install leanprover/lean4:v4.31.0 && \
    elan toolchain install leanprover/lean4:v4.31.0-rc2 && \
    elan toolchain install leanprover/lean4:v4.32.2 && \
    elan toolchain install leanprover/lean4:v4.33.1 && \
    elan toolchain install leanprover/lean4:v4.34.1 && \
    elan toolchain install leanprover/lean4:v4.35.0-rc4 && \
    elan toolchain install leanprover/lean4:v4.35.0 && \
    elan default leanprover/lean4:v4.35.0-rc4

# 5. Prepare non-root user, shared Mathlib cache, shared projects mount, and ephemeral scratch root
RUN groupadd --system --gid 1001 leanrunner && \
    useradd --system --uid 1001 --gid leanrunner --home-dir /home/leanrunner --create-home --shell /bin/bash leanrunner && \
    mkdir -p /home/leanrunner/.cache/mathlib /workspace/projects /tmp/lean-jobs /tmp/warmup && \
    chown -R leanrunner:leanrunner /home/leanrunner /workspace /opt/elan /tmp/lean-jobs /tmp/warmup

WORKDIR /workspace
USER leanrunner
ENV HOME=/home/leanrunner
ENV MATHLIB_CACHE_DIR=/home/leanrunner/.cache/mathlib

# 6. Build-time Lake warmup verifying default toolchain execution offline
RUN cd /tmp/warmup && \
    printf 'leanprover/lean4:v4.35.0-rc4\n' > lean-toolchain && \
    printf 'name = "warmup"\ndefaultTargets = ["Warmup"]\n\n[[lean_lib]]\nname = "Warmup"\n' > lakefile.toml && \
    printf 'def ready : Nat := 42\n' > Warmup.lean && \
    lake build && \
    rm -rf /tmp/warmup

# Expose internal runner API port (not published to host)
EXPOSE 8080

# Healthcheck verifying real runner /readyz probe (requires auth-free local /readyz check)
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -sf http://127.0.0.1:8080/readyz | grep -q '"smokeBuildPassed":true' || exit 1

COPY --chown=leanrunner:leanrunner server.mjs /workspace/server.mjs

CMD ["node", "/workspace/server.mjs"]
