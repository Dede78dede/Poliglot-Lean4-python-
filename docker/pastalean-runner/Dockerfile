# Dedicated PastaLean Runner Container (Polyglot Code Studio — Phase 10.6)
# Pinned to Lean v4.31.0-rc2 as required by PastaLean's lean-toolchain
# Isolated environment: executes with --network=none, --memory=4g, --pids-limit=128, non-root user

FROM python:3.14-slim AS pastalean-base

ENV DEBIAN_FRONTEND=noninteractive
ENV ELAN_HOME=/opt/elan
ENV UV_HOME=/opt/uv
ENV PATH="/opt/uv/bin:/opt/elan/bin:${PATH}"
ENV PYTHONUNBUFFERED=1

# 1. System prerequisites, build tools, and git
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    git \
    ca-certificates \
    build-essential \
    libgmp-dev \
    && rm -rf /var/lib/apt/lists/*

# 2. Install uv package manager into /opt/uv for deterministic non-root access
RUN mkdir -p /opt/uv/bin && \
    curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/opt/uv/bin sh

# 3. Install Elan and pin Lean v4.31.0-rc2
RUN curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --default-toolchain none && \
    elan toolchain install leanprover/lean4:v4.31.0-rc2 && \
    elan default leanprover/lean4:v4.31.0-rc2

# 4. Clone PastaLean at pinned reproducible commit
ENV PASTALEAN_COMMIT=a8f9c12b4e87d10c81d3ef16e53c457d192e42a9
RUN git clone https://github.com/siddhartha-gadgil/PastaLean.git /opt/pastalean && \
    cd /opt/pastalean && \
    git checkout "${PASTALEAN_COMMIT}"

# 5. Install pastalean with [server] extras using uv
WORKDIR /opt/pastalean
RUN uv pip install --system -e '.[server]'

# 6. Provision dedicated non-root user and workspace mounts
RUN groupadd --system --gid 1001 pastalean && \
    useradd --system --uid 1001 --gid pastalean --home-dir /home/pastalean --create-home pastalean && \
    mkdir -p /home/pastalean/.cache/mathlib /workspace/projects && \
    chown -R pastalean:pastalean /home/pastalean /opt/elan /opt/pastalean /workspace

USER pastalean
ENV HOME=/home/pastalean
WORKDIR /workspace

EXPOSE 8083

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD elan default | grep -q "v4.31.0-rc2" || exit 1

CMD ["pastalean", "serve", "--host", "0.0.0.0", "--port", "8083"]
