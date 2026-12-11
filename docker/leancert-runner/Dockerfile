# Dedicated LeanCert Runner Container (Polyglot Code Studio — Phase 10.8)
# Certified numerical verification via LeanCert (alerad/leancert & alerad/leancert-python)
# Pinned to Lean v4.32.0 (LeanCert's verified compatibility target) with Python 3.12-slim

FROM python:3.12-slim AS leancert-base

ENV DEBIAN_FRONTEND=noninteractive
ENV ELAN_HOME=/opt/elan
ENV PATH="/home/leancert/.local/bin:/opt/elan/bin:${PATH}"
ENV PYTHONUNBUFFERED=1

# 1. System prerequisites, build tools, GMP
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    git \
    ca-certificates \
    build-essential \
    libgmp-dev \
    && rm -rf /var/lib/apt/lists/*

# 2. Install Elan and pin Lean v4.32.0 (C1: LeanCert requires Lean v4.32.0)
RUN curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --default-toolchain none && \
    elan toolchain install leanprover/lean4:v4.32.0 && \
    elan default leanprover/lean4:v4.32.0

# 3. Install LeanCert Python SDK v0.3.2
RUN pip install --no-cache-dir leancert==0.3.2

# 4. Clone Lean certificate checkers (alerad/leancert) pinned at explicit ref
ARG LEANCERT_REF=v0.3.2
RUN git clone https://github.com/alerad/leancert.git /opt/leancert && \
    cd /opt/leancert && \
    git checkout "${LEANCERT_REF}"

# 5. Provision dedicated non-root user with scoped writable temp workspace (no chmod 777)
RUN groupadd --system --gid 1001 leancert && \
    useradd --system --uid 1001 --gid leancert --home-dir /home/leancert --create-home leancert && \
    mkdir -p /tmp/leancert_workspace && \
    chown -R leancert:leancert /opt/leancert /opt/elan /home/leancert /tmp/leancert_workspace && \
    chmod 0750 /tmp/leancert_workspace

USER leancert
ENV HOME=/home/leancert
WORKDIR /opt/leancert

EXPOSE 8085

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD lean --version | grep -q "4.32.0" || exit 1

CMD ["python", "-m", "leancert.server", "--host", "0.0.0.0", "--port", "8085"]
