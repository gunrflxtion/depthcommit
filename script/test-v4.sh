#!/usr/bin/env bash
set -euo pipefail

bash "$(dirname "$0")/with-v4-artifacts.sh" forge test --match-contract V4CoreIntegrationTest
