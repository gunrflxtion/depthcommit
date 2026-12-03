#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
forge fmt --check
forge build -q
bash script/with-v4-artifacts.sh forge test --no-match-contract '^(V4ForkTest|SepoliaLifecycleForkTest|SepoliaSmokeForkTest)$'
npm test
npm run demo -- --check --browser
