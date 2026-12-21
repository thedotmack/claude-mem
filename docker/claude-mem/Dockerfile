
# Debian trixie (glibc 2.41): the grammar postinstalls in `npm install` below
# run tree-sitter-cli 0.26's prebuilt binary, and the tree-sitter 0.26 runtime
# loads in the server; both need glibc >= 2.39. Plain node:20 is bookworm
# (glibc 2.36), where the build stops at @derekstride/tree-sitter-sql (#6379).
FROM node:20-trixie

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      git \
      curl \
      ca-certificates \
      unzip \
      jq \
      less \
      procps \
      uuid-runtime \
      sqlite3 \
 && apt-get clean && rm -rf /var/lib/apt/lists/*

ARG BUN_VERSION=1.4.4
ENV BUN_INSTALL="/usr/local/bun"
# Pin the installer script itself by SHA-256 (re-pin when bun.sh ships a new
# one): the release is already pinned by BUN_VERSION, but piping an
# unchecksummed script into bash would execute whatever the CDN serves today.
# TODO: re-verify the installer SHA-256 below against bun.sh for bun 1.4.4.
RUN curl -fsSL https://bun.sh/install -o /tmp/bun-install.sh \
 && echo "04882bf41679d49d9af108657a1e5515bf04fdf2940d12c0d0b1e5d79dc53be8  /tmp/bun-install.sh" | sha256sum -c - \
 && bash /tmp/bun-install.sh "bun-v${BUN_VERSION}" \
 && rm -f /tmp/bun-install.sh \
 && chmod -R a+rX /usr/local/bun
ENV PATH="/usr/local/bun/bin:${PATH}"

RUN mkdir -p /usr/local/share/npm-global \
 && chown -R node:node /usr/local/share/npm-global
ENV NPM_CONFIG_PREFIX=/usr/local/share/npm-global
ENV PATH="/usr/local/share/npm-global/bin:${PATH}"

ARG CLAUDE_CODE_VERSION=latest
USER node
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}

USER root
COPY plugin/ /opt/claude-mem/
RUN chown -R node:node /opt/claude-mem

USER node
# onnxruntime-node's postinstall would add its CUDA provider (about 370 MB) on
# linux/x64. The embedder runs on the CPU, and this image has no CUDA runtime
# to load it with, so skip it, and drop the npm cache the install leaves.
RUN cd /opt/claude-mem \
 && ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm install --omit=dev --legacy-peer-deps \
 && npm cache clean --force

# The embedding model search by meaning uses, fetched into transformers.js's
# cache inside the image; otherwise every new container downloads it at its
# first embed, and one without network access searches by keyword only. The
# default is the `repo` of the default model in src/services/vector/models.ts;
# pass the repo of the model CLAUDE_MEM_EMBEDDING_MODEL names to bake that one.
ARG EMBEDDING_REPO=Xenova/all-MiniLM-L6-v2
RUN cd /opt/claude-mem \
 && node -e "import('@huggingface/transformers').then(t => t.pipeline('feature-extraction', process.argv[1], { dtype: 'fp32' }))" "$EMBEDDING_REPO"

USER root
RUN mkdir -p /home/node/.claude /home/node/.claude-mem /data/claude-mem \
 && chown -R node:node /home/node/.claude /home/node/.claude-mem /data/claude-mem

COPY --chown=node:node docker/claude-mem/entrypoint.sh /usr/local/bin/claude-mem-entrypoint
RUN chmod +x /usr/local/bin/claude-mem-entrypoint

USER node
WORKDIR /home/node

# Phase 10 — server-beta runtime is the only foregrounded process. The legacy
# worker binaries remain available for tooling but are NEVER spawned by the
# entrypoint. Mode selection happens via CLAUDE_MEM_CONTAINER_MODE
# (server | worker | shell). `docker run ... bash` works because shell mode
# falls through to "$@".
ENV CLAUDE_MEM_CONTAINER_MODE=server
ENV CLAUDE_MEM_RUNTIME=server-beta

ENTRYPOINT ["/usr/local/bin/claude-mem-entrypoint"]
CMD []
