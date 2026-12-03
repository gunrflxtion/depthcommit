// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MigrationRegistry} from "../../src/MigrationRegistry.sol";
import {DepthCommitRouter} from "../../src/DepthCommitRouter.sol";
import {LiquidityAuction} from "../../src/LiquidityAuction.sol";
import {V4Lifecycle} from "./V4CoreIntegration.t.sol";
import {ForkVm} from "./V4Fork.t.sol";
import {V4PoolKey, IV4StateView} from "../../src/V4RouteExecutor.sol";
import {IIntegrationManager, IIntegrationPositions} from "../../script/fixtures/V4Fixture.sol";

interface ISepoliaPositions is IIntegrationPositions {
    function permit2() external view returns (address);
}

interface IPermit2Allowance {
    function approve(address token, address spender, uint160 amount, uint48 expiration) external;
}

contract SepoliaLifecycleForkTest is V4Lifecycle {
    ForkVm private constant fork = ForkVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function testExecutesLifecycleWithDeployedSepoliaContracts() external {
        string memory rpc = fork.envOr("DEPTHCOMMIT_SEPOLIA_FORK_RPC", string(""));
        vm.skip(bytes(rpc).length == 0);
        fork.createSelectFork(rpc, fork.envUint("DEPTHCOMMIT_FORK_BLOCK"));
        require(block.chainid == 11155111);

        IIntegrationManager manager = IIntegrationManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
        IV4StateView stateView = IV4StateView(0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C);
        ISepoliaPositions positions = ISepoliaPositions(0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4);
        executeLifecycle(manager, stateView, positions, positions.permit2(), deployProtocol(positions));
    }

    function testExecutesLifecycleThroughPublicDepthCommitDeployment() external {
        string memory rpc = fork.envOr("DEPTHCOMMIT_SEPOLIA_FORK_RPC", string(""));
        vm.skip(bytes(rpc).length == 0);
        fork.createSelectFork(rpc, fork.envUint("DEPTHCOMMIT_PUBLIC_DEPLOY_BLOCK"));
        require(block.chainid == 11155111);

        Protocol memory protocol = Protocol(
            MigrationRegistry(fork.envAddress("DEPTHCOMMIT_PUBLIC_REGISTRY")),
            DepthCommitRouter(fork.envAddress("DEPTHCOMMIT_PUBLIC_ROUTER")),
            LiquidityAuction(fork.envAddress("DEPTHCOMMIT_PUBLIC_AUCTION"))
        );
        IIntegrationManager manager = IIntegrationManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
        IV4StateView stateView = IV4StateView(0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C);
        ISepoliaPositions positions = ISepoliaPositions(address(protocol.auction.vault().positions()));
        executeLifecycle(manager, stateView, positions, positions.permit2(), protocol);
    }

    function approvePositionAllowance(IIntegrationPositions positions, V4PoolKey memory key, address allowance)
        internal
        override
    {
        uint48 expiry = uint48(block.timestamp + 60);
        IPermit2Allowance(allowance).approve(key.currency0, address(positions), 1 ether, expiry);
        IPermit2Allowance(allowance).approve(key.currency1, address(positions), 1 ether, expiry);
    }
}
