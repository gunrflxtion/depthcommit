// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MigrationRegistry} from "../../src/MigrationRegistry.sol";
import {MigrationGuard, IRouteExecutor} from "../../src/MigrationGuard.sol";
import {DepthCommitRouter} from "../../src/DepthCommitRouter.sol";

interface Vm {
    function expectRevert(bytes4 selector) external;
    function warp(uint256 timestamp) external;
}

contract MockExecutor is IRouteExecutor {
    int24 private tick;
    uint128 private liquidity = 100;
    address private output = address(2);

    function setState(int24 tick_, uint128 liquidity_) external {
        tick = tick_;
        liquidity = liquidity_;
    }

    function setOutput(address output_) external {
        output = output_;
    }

    function assets(bytes32) external view returns (address, address) {
        return (address(1), output);
    }

    function poolState(bytes32) external view returns (int24, uint128) {
        return (tick, liquidity);
    }

    function swap(bytes32, address, uint256 amountIn, uint256, uint256) external pure returns (uint256) {
        return amountIn;
    }
}

contract DepthCommitRouterTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant ROUTE = keccak256("test route");

    MigrationRegistry private registry;
    DepthCommitRouter private router;
    MockExecutor private executor;

    function setUp() public {
        registry = new MigrationRegistry(address(this));
        router = new DepthCommitRouter(new MigrationGuard(registry));
        executor = new MockExecutor();
        registry.configure(ROUTE, address(executor), -10, 10, 100);
        registry.setActive(ROUTE, true);
        registry.issuePermit(ROUTE, address(this), uint64(block.timestamp + 60));
    }

    function testPauseInvalidatesPendingSwapEvenAfterPermitReissue() public {
        uint256 deadline = block.timestamp + 60;
        registry.setActive(ROUTE, false);

        vm.expectRevert(MigrationGuard.RouteInactive.selector);
        router.swap(ROUTE, 1, 10, 10, deadline);

        registry.setActive(ROUTE, true);
        vm.expectRevert(MigrationGuard.InvalidPermit.selector);
        router.swap(ROUTE, 1, 10, 10, deadline);

        registry.issuePermit(ROUTE, address(this), uint64(deadline));
        vm.expectRevert(MigrationGuard.InvalidPermit.selector);
        router.swap(ROUTE, 1, 10, 10, deadline);
        require(router.swap(ROUTE, 2, 10, 10, deadline) == 10);
    }

    function testRejectsUnsafeLiveTickAndLiquidity() public {
        uint256 deadline = block.timestamp + 60;
        executor.setState(11, 100);
        vm.expectRevert(MigrationGuard.PoolOutsidePolicy.selector);
        router.swap(ROUTE, 1, 10, 10, deadline);

        executor.setState(0, 99);
        vm.expectRevert(MigrationGuard.PoolOutsidePolicy.selector);
        router.swap(ROUTE, 1, 10, 10, deadline);

        executor.setState(-10, 100);
        require(router.swap(ROUTE, 1, 10, 10, deadline) == 10);
    }

    function testRejectsExpiredPermitAndDeadline() public {
        uint256 deadline = block.timestamp + 60;
        vm.warp(deadline);
        vm.expectRevert(MigrationGuard.InvalidPermit.selector);
        router.swap(ROUTE, 1, 10, 10, deadline);

        vm.warp(deadline + 1);
        vm.expectRevert(DepthCommitRouter.InvalidSwap.selector);
        router.swap(ROUTE, 1, 10, 10, deadline);
    }

    function testCanaryLimitAndPausedRouteUseFallback() public {
        bytes32 fallbackRoute = keccak256("fallback");
        registry.configure(fallbackRoute, address(executor), -10, 10, 100);
        registry.setActive(fallbackRoute, true);
        uint64 deadline = uint64(block.timestamp + 60);
        registry.issuePermit(fallbackRoute, address(this), deadline);

        MigrationRegistry.Routing memory settings;
        settings.volumeLimit = 10;
        settings.fallbackRoute = fallbackRoute;
        registry.configureRouting(ROUTE, settings);
        registry.issuePermit(ROUTE, address(this), deadline);

        require(router.swap(ROUTE, 2, 10, 10, deadline) == 10);
        vm.expectRevert(DepthCommitRouter.VolumeLimitExceeded.selector);
        router.swap(ROUTE, 2, 1, 1, deadline);
        require(router.swapWithFallback(ROUTE, 2, fallbackRoute, 1, 5, 5, deadline) == 5);
        require(router.volume(ROUTE, 2) == 10);

        registry.setActive(ROUTE, false);
        require(router.swapWithFallback(ROUTE, 2, fallbackRoute, 1, 5, 5, deadline) == 5);
    }

    function testRampUsesSeparateVolumeAndRevokesPriorVersion() public {
        uint64 deadline = uint64(block.timestamp + 60);
        MigrationRegistry.Routing memory settings;
        settings.volumeLimit = 10;
        registry.configureRouting(ROUTE, settings);
        registry.issuePermit(ROUTE, address(this), deadline);
        require(router.swap(ROUTE, 2, 10, 10, deadline) == 10);

        settings.volumeLimit = 25;
        registry.configureRouting(ROUTE, settings);
        registry.issuePermit(ROUTE, address(this), deadline);
        vm.expectRevert(MigrationGuard.InvalidPermit.selector);
        router.swap(ROUTE, 2, 1, 1, deadline);
        require(router.swap(ROUTE, 3, 25, 25, deadline) == 25);
        require(router.volume(ROUTE, 2) == 10 && router.volume(ROUTE, 3) == 25);
        vm.expectRevert(DepthCommitRouter.VolumeLimitExceeded.selector);
        router.swap(ROUTE, 3, 1, 1, deadline);
    }

    function testRejectsMissingOrMismatchedFallbackAssets() public {
        bytes32 alternate = keccak256("alternate");
        MigrationRegistry.Routing memory settings;
        settings.fallbackRoute = alternate;
        vm.expectRevert(MigrationRegistry.InvalidConfiguration.selector);
        registry.configureRouting(ROUTE, settings);

        MockExecutor other = new MockExecutor();
        other.setOutput(address(3));
        registry.configure(alternate, address(other), -10, 10, 100);
        vm.expectRevert(MigrationRegistry.InvalidConfiguration.selector);
        registry.configureRouting(ROUTE, settings);

        other.setOutput(address(2));
        registry.configureRouting(ROUTE, settings);
        registry.setActive(ROUTE, false);
        other.setOutput(address(3));
        vm.expectRevert(DepthCommitRouter.InvalidSwap.selector);
        router.swapWithFallback(ROUTE, 2, alternate, 1, 1, 1, block.timestamp);
    }

    function testEnforcesMinOut() public {
        vm.expectRevert(DepthCommitRouter.InsufficientOutput.selector);
        router.swap(ROUTE, 1, 10, 11, block.timestamp);
    }
}
