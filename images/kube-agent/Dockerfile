ARG BASE=ghcr.io/misterdonnuts/octopus-agent-base:latest

FROM --platform=$BUILDPLATFORM golang:1.26.12-alpine@sha256:e48d0fb2a2d1aa6959b08cc4424ac6ec0f166af3812b6beec13b56dfc401c674 AS execagent-build
ARG TARGETOS=linux
ARG TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN for attempt in 1 2 3; do go mod download && break; \
      [ "$attempt" = 3 ] && exit 1; echo "go mod download failed, retry $attempt/2" >&2; sleep $((attempt * 15)); \
    done
COPY . .
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -o /out/sandbox-execagent ./cmd/sandbox-execagent

FROM ${BASE}

ARG ENGINES="claude-code codex opencode"
ARG CLAUDE_CODE_VERSION=2.1.355
ARG CLAUDE_CODE_INSTALL=first-run
ARG CODEX_VERSION=0.142.0
ARG MCP_REMOTE_VERSION=0.1.38
ARG OPENCODE_VERSION=1.18.35
ARG NPM_CONFIG_FETCH_RETRIES=5
ARG NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=120000
COPY images/snippets/engine-shim.sh /tmp/engine-shim.sh
ARG BUILDPLATFORM
ARG TARGETPLATFORM
RUN set -eu; \
    shim() { \
      rm -f "/usr/local/bin/$3"; \
      sed -e "s|@ENGINE@|$1|" -e "s|@LABEL@|$2|" -e "s|@PACKAGE@|$4|" -e "s|@VERSION@|$5|" -e "s|@BIN@|$6|" \
        -e "s|@IMAGE_COPY@|$7|" -e "s|@VERSION_ENV@|OCTOPUS_ENGINE_VERSION_$(echo "$1" | tr 'a-z-' 'A-Z_')|" \
        /tmp/engine-shim.sh >"/usr/local/bin/$3"; \
      chmod 755 "/usr/local/bin/$3"; \
    }; \
    for engine in ${ENGINES}; do \
      case "$engine" in \
        claude-code) \
          copy=""; \
          case "${CLAUDE_CODE_INSTALL}" in \
            build) \
              npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"; \
              copy="$(readlink -f /usr/local/bin/claude)" ;; \
            first-run) ;; \
            *) echo "CLAUDE_CODE_INSTALL must be first-run or build, not ${CLAUDE_CODE_INSTALL}" >&2; exit 1 ;; \
          esac; \
          shim claude-code "Claude Code" claude @anthropic-ai/claude-code "${CLAUDE_CODE_VERSION}" bin/claude "$copy" ;; \
        codex) \
          npm install -g "@openai/codex@${CODEX_VERSION}" "mcp-remote@${MCP_REMOTE_VERSION}"; \
          copy="$(readlink -f /usr/local/bin/codex)"; \
          shim codex Codex codex @openai/codex "${CODEX_VERSION}" bin/codex "$copy" ;; \
        opencode) \
          case "$(dpkg --print-architecture)" in \
            amd64) oc=opencode-linux-x64 ;; \
            arm64) oc=opencode-linux-arm64 ;; \
            *) echo "no OpenCode build for $(dpkg --print-architecture)" >&2; exit 1 ;; \
          esac; \
          npm install -g "${oc}@${OPENCODE_VERSION}"; \
          copy="$(npm root -g)/${oc}/bin/opencode"; \
          shim opencode OpenCode opencode "${oc}" "${OPENCODE_VERSION}" "lib/node_modules/${oc}/bin/opencode" "$copy"; \
          if [ "$BUILDPLATFORM" = "$TARGETPLATFORM" ]; then HOME=/tmp/opencode-check opencode --version; fi ;; \
        *) echo "unknown engine in ENGINES: $engine" >&2; exit 1 ;; \
      esac; \
    done; \
    npm cache clean --force; \
    rm -rf /root/.npm /tmp/*

COPY --from=execagent-build /out/sandbox-execagent /usr/local/bin/sandbox-execagent

COPY images/entrypoint-base.sh      /workspace/entrypoint.sh
COPY images/kube-agent-entrypoint.sh /workspace/kube-entrypoint.sh
COPY images/snippets                /workspace/snippets

RUN mkdir -p /workspace/runs /workspace/instructions /workspace/skills /workspace/tools /opt/thulu-engines \
  && chmod +x /workspace/entrypoint.sh /workspace/kube-entrypoint.sh \
  && chown -R 1000:1000 /workspace /opt/thulu-engines

LABEL io.thulu.claude-code.install="${CLAUDE_CODE_INSTALL}" \
      io.thulu.claude-code.version="${CLAUDE_CODE_VERSION}"

ENV HOME=/home/node
USER 1000:1000

ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/bin/bash", "/workspace/kube-entrypoint.sh"]
