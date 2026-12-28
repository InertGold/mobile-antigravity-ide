# Use Debian Bookworm Slim for minimal disk footprint and glibc compatibility
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    BUN_INSTALL=/usr/local \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8

# Install minimal runtime dependencies
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        git \
        unzip \
        procps \
        openssh-client \
    && rm -rf /var/lib/apt/lists/*

# Install Bun globally (/usr/local/bin/bun)
RUN curl -fsSL https://bun.sh/install | bash \
    && ln -sf /usr/local/bin/bun /usr/local/bin/bunx \
    && bun --version

# Create non-root devbox user matching Codespaces convention (UID/GID 1000)
RUN groupadd --gid 1000 vscode \
    && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash vscode \
    && mkdir -p /home/vscode/projects /home/vscode/.gemini/antigravity-cli /home/vscode/.local/bin /home/vscode/ide \
    && chown -R vscode:vscode /home/vscode

USER vscode
ENV HOME=/home/vscode \
    PATH="/home/vscode/.local/bin:/usr/local/bin:${PATH}"

# Install official Antigravity CLI (agy) non-interactively
RUN curl -fsSL https://antigravity.google/cli/install.sh | bash \
    && command -v agy \
    && agy --version \
    && agy acp --help

# Ensure agy and bun are on default PATH for non-interactive shells (SSH, postCreate, postStart)
USER root
RUN AGY_PATH="$(PATH=/home/vscode/.local/bin:/usr/local/bin:/usr/bin:/bin command -v agy)" \
    && test -n "$AGY_PATH" \
    && if [ "$AGY_PATH" != "/usr/local/bin/agy" ]; then ln -sf "$AGY_PATH" /usr/local/bin/agy; fi \
    && printf 'PATH="/home/vscode/.local/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"\n' > /etc/environment \
    && printf '\nexport PATH="/home/vscode/.local/bin:/usr/local/bin:$PATH"\n' >> /home/vscode/.bashrc \
    && printf '\nexport PATH="/home/vscode/.local/bin:/usr/local/bin:$PATH"\n' >> /home/vscode/.profile \
    && chown vscode:vscode /home/vscode/.bashrc /home/vscode/.profile
USER vscode

# Copy manifests and install workspace dependencies (cached layer)
COPY --chown=vscode:vscode package.json tsconfig.json /home/vscode/ide/
COPY --chown=vscode:vscode bridge/package.json bridge/tsconfig.json /home/vscode/ide/bridge/
COPY --chown=vscode:vscode app/package.json app/tsconfig.json /home/vscode/ide/app/
WORKDIR /home/vscode/ide
RUN bun install

# Copy bridge and frontend sources and build app/dist
COPY --chown=vscode:vscode bridge /home/vscode/ide/bridge
COPY --chown=vscode:vscode app /home/vscode/ide/app
RUN bun run --cwd app build

# Default working directory for 1-Devbox-per-user layout
WORKDIR /home/vscode/ide

EXPOSE 8787

# Start single-origin Hono bridge serving app/dist + /api + /ws
CMD ["bun", "run", "--cwd", "bridge", "start"]
