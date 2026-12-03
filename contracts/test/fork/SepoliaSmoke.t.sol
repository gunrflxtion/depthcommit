// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {SepoliaSmoke, ISmokePermit2} from "../../script/SepoliaSmoke.s.sol";
import {IIntegrationManager, IIntegrationPositions} from "../../script/fixtures/V4Fixture.sol";
import {MigrationRegistry, IRouteCommitment} from "../../src/MigrationRegistry.sol";
import {MigrationGuard} from "../../src/MigrationGuard.sol";
import {DepthCommitRouter} from "../../src/DepthCommitRouter.sol";
import {V4RouteExecutor, IV4StateView} from "../../src/V4RouteExecutor.sol";
import {LiquidityAuction} from "../../src/LiquidityAuction.sol";
import {CommitmentVault} from "../../src/CommitmentVault.sol";
import {ForkVm} from "./V4Fork.t.sol";

interface SmokeVm {
    function warp(uint256 timestamp) external;
    function prank(address sender) external;
    function deal(address account, uint256 balance) external;
    function expectRevert(bytes4 selector) external;
}

contract SepoliaSmokeForkTest {
    ForkVm private constant fork = ForkVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    SmokeVm private constant vm = SmokeVm(address(fork));
    MigrationRegistry private constant REGISTRY = MigrationRegistry(0x1Fecff6a685b363ca46e3157d5667E21089EA1c6);
    DepthCommitRouter private constant ROUTER = DepthCommitRouter(0x887b910eB751DFEb3E3B1983a189eD0F1f96F421);
    LiquidityAuction private constant AUCTION = LiquidityAuction(0x2c0291A303221E6664a969C8942413282923B5B2);

    function testSmokeFixtureThroughSepoliaDeployment() external {
        string memory rpc = fork.envOr("DEPTHCOMMIT_SEPOLIA_FORK_RPC", string(""));
        fork.skip(bytes(rpc).length == 0);
        fork.createSelectFork(rpc, fork.envUint("DEPTHCOMMIT_SMOKE_FORK_BLOCK"));
        vm.deal(address(this), 110);

        IIntegrationManager manager = IIntegrationManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
        SepoliaSmoke smoke = new SepoliaSmoke(
            manager,
            IIntegrationPositions(address(AUCTION.vault().positions())),
            ISmokePermit2(0x000000000022D473030F116dDEE9F6B43aC78BA3)
        );
        V4RouteExecutor executor = new V4RouteExecutor(
            manager, IV4StateView(0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C), address(ROUTER), smoke.poolKey(), true
        );

        uint64 bidEnd = uint64(block.timestamp) + 120;
        address treasury = AUCTION.treasury();
        bytes32 poolId = executor.poolId();
        vm.prank(treasury);
        uint256 id = AUCTION.open{value: 100}(
            LiquidityAuction.Terms(
                CommitmentVault.Requirement(poolId, -120, 120, 1 ether), bidEnd, 120, bidEnd + 600, 15 minutes, 10
            )
        );
        smoke.bid{value: 10}(AUCTION, id);
        vm.warp(bidEnd);
        smoke.lock(AUCTION, id);

        bytes32 route = executor.routeId();
        vm.prank(treasury);
        REGISTRY.configure(route, address(executor), -120, 119, 1 ether);
        vm.prank(treasury);
        REGISTRY.configureRouting(route, MigrationRegistry.Routing(IRouteCommitment(address(AUCTION)), id, 2e12, 0));
        vm.prank(treasury);
        REGISTRY.setActive(route, true);
        vm.prank(treasury);
        REGISTRY.issuePermit(route, address(smoke), uint64(block.timestamp + 600));
        smoke.swap(ROUTER, executor, 2);
        vm.prank(treasury);
        REGISTRY.setActive(route, false);

        vm.expectRevert(MigrationGuard.RouteInactive.selector);
        smoke.swap(ROUTER, executor, 2);
    }
}
