# ai-plan shared service image (aiplan serve --shared) — behind a trusted gateway (docs/gateway.md); example deployment: deploy/compose.yml.
# Build from the repository root: docker build -t ai-plan .   (another base: --build-arg BASE=node:22-alpine3.24; pinned because Alpine 3.25 has no postgresql16 for the test stage)
# Run: PLAN_SERVICE_KEY (32+ characters) and PLAN_DB only from the container's environment; publish no port, only the gateway reaches it.
# Stop: SIGTERM (docker stop) — the service closes connections and the base and exits 0.
ARG BASE=node:22-alpine3.24

# ── regression: an image of a broken tool is not built. Runs as USER node, like the service. Postgres runs next to the stage
# (initdb in /tmp, trust on 127.0.0.1); browser checks SKIP here (no Chromium) — the local run before a merge covers them.
# Neither Postgres nor the tests go into the final image.
FROM $BASE AS test
RUN apk add --no-cache bash curl coreutils gawk postgresql16
COPY --chown=node:node bin /opt/plan/bin
COPY --chown=node:node src /opt/plan/src
COPY --chown=node:node test /opt/plan/test
USER node
RUN set -e; cd /tmp; export NODE_NO_WARNINGS=1; \
    initdb -D /tmp/pg -U postgres --auth=trust -E UTF8 --locale=C.UTF-8 >/dev/null; \
    pg_ctl -D /tmp/pg -o "-c listen_addresses=127.0.0.1 -p 5432 -k /tmp -c fsync=off" -w -l /tmp/pg.log start >/dev/null; \
    export PLAN_TEST_PG_URL=postgres://postgres@127.0.0.1:5432/postgres; \
    bash /opt/plan/test/run.sh > /tmp/plan.test.log 2>&1 || { grep -v '^ok' /tmp/plan.test.log | tail -80; exit 1; }; \
    tail -3 /tmp/plan.test.log; \
    pg_ctl -D /tmp/pg -m fast -w stop >/dev/null; echo ok > /tmp/plan.tested

# ── service: the tool only. The regression mark is copied from the test stage — without it BuildKit would skip that stage
FROM $BASE
# curl for HEALTHCHECK; bash for bin/aiplan (docker exec … aiplan migrate). Time zones come from Node's ICU (PLAN_TZ), no tzdata needed
RUN apk add --no-cache bash curl
COPY bin /opt/plan/bin
COPY src /opt/plan/src
COPY --from=test /tmp/plan.tested /opt/plan/.tested
RUN ln -s /opt/plan/bin/aiplan /usr/local/bin/aiplan
ENV NODE_NO_WARNINGS=1
USER node
EXPOSE 7400
# /healthz — no key, no database access: { ok, version, backup_at: null, backup: "external" }
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD curl -fsS http://127.0.0.1:7400/healthz >/dev/null || exit 1
CMD ["node", "/opt/plan/src/plan.mjs", "serve", "--shared", "--host", "0.0.0.0", "--port", "7400"]
