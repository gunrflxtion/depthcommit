// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MigrationRegistry} from "../src/MigrationRegistry.sol";
import {MigrationGuard} from "../src/MigrationGuard.sol";
import {DepthCommitRouter} from "../src/DepthCommitRouter.sol";
import {LiquidityAuction} from "../src/LiquidityAuction.sol";
import {IV4PositionManager} from "../src/CommitmentVault.sol";

interface DeploymentVm {
    function envAddress(string calldata name) external view returns (address);
    function startBroadcast() external;
    function stopBroadcast() external;
}

contract Deploy {
    DeploymentVm private constant vm = DeploymentVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external returns (MigrationRegistry registry, DepthCommitRouter router, LiquidityAuction auction) {
        address treasury = vm.envAddress("TREASURY_ADDRESS");
        IV4PositionManager positions = IV4PositionManager(vm.envAddress("POSITION_MANAGER_ADDRESS"));

        vm.startBroadcast();
        registry = new MigrationRegistry(treasury);
        router = new DepthCommitRouter(new MigrationGuard(registry));
        auction = new LiquidityAuction(treasury, positions);
        vm.stopBroadcast();
    }
}
