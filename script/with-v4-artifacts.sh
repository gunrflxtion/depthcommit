#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
artifacts=$(mktemp -d)
trap 'rm -rf -- "$artifacts"' EXIT

npm pack --silent --pack-destination "$artifacts" @uniswap/v4-core@1.0.2 @uniswap/v4-periphery@1.0.3 >/dev/null

bytecode() {
    tar -xOf "$artifacts/$1" "$2" | node --input-type=module -e '
        import { readFileSync } from "node:fs";
        const artifact = JSON.parse(readFileSync(0, "utf8"));
        process.stdout.write(artifact.bytecode.object);
    '
}

DEPTHCOMMIT_V4_MANAGER_BYTECODE=$(bytecode uniswap-v4-core-1.0.2.tgz package/out/PoolManager.sol/PoolManager.json)
DEPTHCOMMIT_V4_STATE_VIEW_BYTECODE=$(bytecode uniswap-v4-periphery-1.0.3.tgz package/foundry-out/StateView.sol/StateView.json)
DEPTHCOMMIT_V4_POSITION_MANAGER_BYTECODE=$(bytecode uniswap-v4-periphery-1.0.3.tgz package/foundry-out/PositionManager.sol/PositionManager.json)
export DEPTHCOMMIT_V4_POSITION_MANAGER_BYTECODE
export DEPTHCOMMIT_V4_MANAGER_BYTECODE DEPTHCOMMIT_V4_STATE_VIEW_BYTECODE
"$@"
