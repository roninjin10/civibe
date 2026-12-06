#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm pack --silent --pack-destination "$tmp"
cp examples/merge-queue.ci "$tmp/queue.ci"
cd "$tmp"
echo '{"private":true,"type":"module"}' >package.json
npm install --no-audit --no-fund ./civibe-*.tgz
npx --no-install civibe prompt | grep 'name: civibe'
npx --no-install civibe check queue.ci
npx --no-install civibe run queue.ci >receipt.json
test "$(head -1 .civibe/landed)" = hotfix
