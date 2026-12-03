// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MigrationRegistry, IRouteCommitment} from "../../src/MigrationRegistry.sol";
import {MigrationGuard} from "../../src/MigrationGuard.sol";
import {DepthCommitRouter} from "../../src/DepthCommitRouter.sol";
import {V4PoolKey, IV4PoolManager, IV4StateView, V4RouteExecutor} from "../../src/V4RouteExecutor.sol";
import {CommitmentVault, IV4PositionManager} from "../../src/CommitmentVault.sol";
import {LiquidityAuction} from "../../src/LiquidityAuction.sol";
import {
    IIntegrationManager,
    IIntegrationPositions,
    LocalTokenAllowance,
    MockRouteToken,
    V4Fixture
} from "../../script/fixtures/V4Fixture.sol";

interface CoreVm {
    function envOr(string calldata name, bytes calldata defaultValue) external view returns (bytes memory);
    function skip(bool skipTest) external;
    function deal(address account, uint256 balance) external;
    function warp(uint256 timestamp) external;
    function expectRevert(bytes4 selector) external;
    function prank(address sender) external;
}

abstract contract V4Lifecycle is V4Fixture {
    CoreVm internal constant vm = CoreVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    struct Protocol {
        MigrationRegistry registry;
        DepthCommitRouter router;
        LiquidityAuction auction;
    }

    function commit(LiquidityAuction auction, IIntegrationPositions positions, bytes32 poolId, uint256 tokenId)
        private
        returns (uint256 id)
    {
        uint64 now_ = uint64(block.timestamp);
        vm.deal(address(this), 110);
        address treasury = auction.treasury();
        vm.prank(treasury);
        id = auction.open{value: 100}(
            LiquidityAuction.Terms(
                CommitmentVault.Requirement(poolId, -120, 120, 1 ether), now_ + 5, 5, now_ + 20, 30, 10
            )
        );
        auction.bid{value: 10}(id, 50, address(0));
        vm.warp(now_ + 5);
        auction.advance(id);
        positions.approve(address(auction.vault()), tokenId);
        auction.activate(id, tokenId);
    }

    function createRoute(
        IIntegrationManager manager,
        IV4StateView stateView,
        IIntegrationPositions positions,
        address allowance,
        DepthCommitRouter router
    ) private returns (V4RouteExecutor executor, uint256 tokenId) {
        V4PoolKey memory key;
        (key, tokenId) = seedPool(manager, positions, allowance);
        executor = new V4RouteExecutor(manager, stateView, address(router), key, true);
    }

    function seedPool(IIntegrationManager manager, IIntegrationPositions positions, address allowance)
        private
        returns (V4PoolKey memory key, uint256 tokenId)
    {
        MockRouteToken a = new MockRouteToken();
        MockRouteToken b = new MockRouteToken();
        (MockRouteToken input, MockRouteToken output) = address(a) < address(b) ? (a, b) : (b, a);
        key = V4PoolKey(address(input), address(output), 500, 10, address(0));
        manager.initialize(key, 1 << 96);
        input.mint(address(this), 1 ether);
        output.mint(address(this), 1 ether);
        approvePositionAllowance(positions, key, allowance);
        tokenId = mintPosition(positions, key, allowance);
    }

    function approvePositionAllowance(IIntegrationPositions, V4PoolKey memory, address) internal virtual {}

    function deployProtocol(IIntegrationPositions positions) internal returns (Protocol memory protocol) {
        protocol.registry = new MigrationRegistry(address(this));
        MigrationGuard guard = new MigrationGuard(protocol.registry);
        protocol.router = new DepthCommitRouter(guard);
        protocol.auction = new LiquidityAuction(address(this), positions);
    }

    function executeLifecycle(
        IIntegrationManager manager,
        IV4StateView stateView,
        IIntegrationPositions positions,
        address allowance,
        Protocol memory protocol
    ) internal {
        (V4RouteExecutor executor, uint256 tokenId) =
            createRoute(manager, stateView, positions, allowance, protocol.router);
        uint256 id = commit(protocol.auction, positions, executor.poolId(), tokenId);
        bytes32 routeId = enableRoute(protocol, executor, id);
        checkSwap(executor, protocol.router, routeId);

        vm.warp(protocol.auction.getAuction(id).deadline);
        vm.expectRevert(MigrationGuard.CommitmentUnavailable.selector);
        protocol.router.swap(routeId, 2, 1, 1, block.timestamp);
        protocol.auction.complete(id);
        protocol.auction.vault().release(tokenId);
        require(positions.ownerOf(tokenId) == address(this));
        address treasury = protocol.auction.treasury();
        require(protocol.auction.credit(address(this)) == (treasury == address(this) ? 110 : 60));
        if (treasury != address(this)) require(protocol.auction.credit(treasury) == 50);
    }

    function enableRoute(Protocol memory protocol, V4RouteExecutor executor, uint256 id)
        private
        returns (bytes32 routeId)
    {
        routeId = executor.routeId();
        MigrationRegistry registry = protocol.registry;
        address treasury = registry.treasury();
        vm.prank(treasury);
        registry.configure(routeId, address(executor), -120, 119, 1 ether);
        vm.prank(treasury);
        registry.configureRouting(
            routeId, MigrationRegistry.Routing(IRouteCommitment(address(protocol.auction)), id, 1e12, 0)
        );
        vm.prank(treasury);
        registry.setActive(routeId, true);
        vm.prank(treasury);
        registry.issuePermit(routeId, address(this), uint64(block.timestamp + 60));
    }

    function checkSwap(V4RouteExecutor executor, DepthCommitRouter router, bytes32 routeId) private {
        (address input, address output) = executor.assets(routeId);
        uint256 beforeBalance = MockRouteToken(output).balanceOf(address(this));
        MockRouteToken(input).approve(address(executor), 1e12);
        uint256 received = router.swap(routeId, 2, 1e12, 9e11, block.timestamp);
        require(received == MockRouteToken(output).balanceOf(address(this)) - beforeBalance);
        require(received >= 9e11 && received < 1e12);
    }
}

contract V4CoreIntegrationTest is V4Lifecycle {
    function deploy(bytes memory creationCode, bytes memory args) private returns (address target) {
        bytes memory initCode = abi.encodePacked(creationCode, args);
        assembly ("memory-safe") {
            target := create(0, add(initCode, 32), mload(initCode))
        }
        require(target != address(0));
    }

    function deployV4()
        private
        returns (
            IIntegrationManager manager,
            IV4StateView stateView,
            IIntegrationPositions positions,
            address allowance
        )
    {
        bytes memory managerCode = vm.envOr("DEPTHCOMMIT_V4_MANAGER_BYTECODE", bytes(""));
        bytes memory viewCode = vm.envOr("DEPTHCOMMIT_V4_STATE_VIEW_BYTECODE", bytes(""));
        bytes memory positionsCode = vm.envOr("DEPTHCOMMIT_V4_POSITION_MANAGER_BYTECODE", bytes(""));
        vm.skip(managerCode.length == 0 || viewCode.length == 0 || positionsCode.length == 0);

        manager = IIntegrationManager(deploy(managerCode, abi.encode(address(this))));
        stateView = IV4StateView(deploy(viewCode, abi.encode(address(manager))));
        allowance = address(new LocalTokenAllowance());
        positions = IIntegrationPositions(
            deploy(positionsCode, abi.encode(address(manager), allowance, uint256(100_000), address(0), address(0)))
        );
    }

    function testExecutesAgainstPublishedUniswapV4Artifacts() external {
        (IIntegrationManager manager, IV4StateView stateView, IIntegrationPositions positions, address allowance) =
            deployV4();
        executeLifecycle(manager, stateView, positions, allowance, deployProtocol(positions));
    }
}
