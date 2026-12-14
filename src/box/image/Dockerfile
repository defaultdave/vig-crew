# The box image (RFC 5.8, 9.11): the arm64 Playwright image, pinned by digest, plus the probe and the entry script.
# Nothing from the workspace devcontainer recipes: no sudo, no NET_ADMIN, no agent extensions, no GitHub route.
# The tag is for the reader; the digest is what is pulled. Bump both together, then run the probe and the trap test again.
FROM mcr.microsoft.com/playwright:v1.66.0-noble@sha256:34fd38488e4367bb217f88795119f8f07eb2822ee8684d7f24d3430945319bbe
COPY checks.mjs probe.mjs entry.sh export.mjs /box/
# The image's own non-root user (uid 1001). Nothing in the box runs as root.
USER pwuser
WORKDIR /work
