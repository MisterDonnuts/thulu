ARG BASE=ghcr.io/misterdonnuts/octopus-agent:latest
FROM ${BASE}

ENV HOME=/root

ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/workspace/entrypoint.sh"]
