#!/usr/bin/env bash
# Build the Mattermost plugin bundle: server binaries (linux amd64 + arm64) + webapp + manifest → mattermost/dist/ai-plan.tar.gz.
# Run: mattermost/build.sh [GOARCH…]   (needs Go; the tests run first)
set -euo pipefail
cd "$(dirname "$0")"
arches=("${@:-amd64 arm64}"); [ $# -gt 0 ] || arches=(amd64 arm64)
(cd server && go test ./... >/dev/null)
for a in "${arches[@]}"; do (cd server && CGO_ENABLED=0 GOOS=linux GOARCH="$a" go build -trimpath -o "dist/plugin-linux-$a" .); done
rm -rf .bundle dist/ai-plan.tar.gz && mkdir -p .bundle/ai-plan/server/dist dist
cp -r plugin.json webapp .bundle/ai-plan/ && cp server/dist/plugin-linux-* .bundle/ai-plan/server/dist/
tar -C .bundle -czf dist/ai-plan.tar.gz ai-plan && rm -rf .bundle   # a tar entry for every directory: Mattermost extracts without MkdirAll
echo "$PWD/dist/ai-plan.tar.gz"
