// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {V4PoolKey, IV4PoolManager, IV4StateView, V4RouteExecutor} from "../../src/V4RouteExecutor.sol";

interface ForkVm {
    function envOr(string calldata name, string calldata defaultValue) external view returns (string memory);
    function envAddress(string calldata name) external view returns (address);
    function envUint(string calldata name) external view returns (uint256);
    function envInt(string calldata name) external view returns (int256);
    function createSelectFork(string calldata rpc, uint256 blockNumber) external returns (uint256);
    function skip(bool skipTest) external;
}

contract V4ForkTest {
    ForkVm private constant vm = ForkVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function testReadsInitializedHooklessPoolOnFork() external {
        string memory rpc = vm.envOr("DEPTHCOMMIT_TESTNET_FORK_RPC", string(""));
        vm.skip(bytes(rpc).length == 0);
        vm.createSelectFork(rpc, vm.envUint("DEPTHCOMMIT_FORK_BLOCK"));

        IV4PoolManager manager = IV4PoolManager(vm.envAddress("DEPTHCOMMIT_FORK_MANAGER"));
        IV4StateView stateView = IV4StateView(vm.envAddress("DEPTHCOMMIT_FORK_STATE_VIEW"));
        V4PoolKey memory key = V4PoolKey(
            vm.envAddress("DEPTHCOMMIT_FORK_TOKEN0"),
            vm.envAddress("DEPTHCOMMIT_FORK_TOKEN1"),
            uint24(vm.envUint("DEPTHCOMMIT_FORK_FEE")),
            int24(vm.envInt("DEPTHCOMMIT_FORK_TICK_SPACING")),
            address(0)
        );
        V4RouteExecutor executor = new V4RouteExecutor(manager, stateView, address(this), key, true);
        (uint160 sqrtPrice, int24 tick,,) = stateView.getSlot0(executor.poolId());
        (int24 routeTick, uint128 liquidity) = executor.poolState(executor.routeId());
        require(sqrtPrice != 0 && liquidity > 0 && routeTick == tick);
    }
}
