// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MigrationGuard, IRouteExecutor} from "./MigrationGuard.sol";
import {MigrationRegistry} from "./MigrationRegistry.sol";

contract DepthCommitRouter {
    error InvalidSwap();
    error InsufficientOutput();
    error ReentrantSwap();
    error VolumeLimitExceeded();

    MigrationGuard public immutable guard;
    mapping(bytes32 => mapping(uint64 => uint256)) public volume;
    bool private swapping;

    event SwapExecuted(bytes32 indexed route, address indexed trader, uint256 amountIn, uint256 amountOut);
    event FallbackUsed(bytes32 indexed primaryRoute, bytes32 indexed fallbackRoute, address indexed trader);

    constructor(MigrationGuard guard_) {
        guard = guard_;
    }

    modifier duringSwap() {
        if (swapping) revert ReentrantSwap();
        swapping = true;
        _;
        swapping = false;
    }

    function swap(bytes32 route, uint64 permitVersion, uint256 amountIn, uint256 minOut, uint256 deadline)
        external
        duringSwap
        returns (uint256)
    {
        return execute(route, permitVersion, msg.sender, amountIn, minOut, deadline);
    }

    function swapWithFallback(
        bytes32 route,
        uint64 permitVersion,
        bytes32 fallbackRoute,
        uint64 fallbackVersion,
        uint256 amountIn,
        uint256 minOut,
        uint256 deadline
    ) external duringSwap returns (uint256) {
        MigrationRegistry registry = guard.registry();
        if (fallbackRoute == bytes32(0) || registry.getRouting(route).fallbackRoute != fallbackRoute) {
            revert InvalidSwap();
        }

        try this.tryPrimary(route, permitVersion, msg.sender, amountIn, minOut, deadline) returns (uint256 amountOut) {
            return amountOut;
        } catch {
            if (!registry.routesShareAssets(route, fallbackRoute)) revert InvalidSwap();
            emit FallbackUsed(route, fallbackRoute, msg.sender);
            return execute(fallbackRoute, fallbackVersion, msg.sender, amountIn, minOut, deadline);
        }
    }

    function tryPrimary(
        bytes32 route,
        uint64 version,
        address trader,
        uint256 amountIn,
        uint256 minOut,
        uint256 deadline
    ) external returns (uint256) {
        if (msg.sender != address(this)) revert InvalidSwap();
        return execute(route, version, trader, amountIn, minOut, deadline);
    }

    function execute(bytes32 route, uint64 version, address trader, uint256 amountIn, uint256 minOut, uint256 deadline)
        private
        returns (uint256 amountOut)
    {
        if (amountIn == 0 || minOut == 0 || block.timestamp > deadline) revert InvalidSwap();

        (IRouteExecutor executor, uint256 limit) = guard.validate(route, trader, version);
        if (limit != 0) {
            uint256 spent = volume[route][version];
            if (amountIn > limit - spent) revert VolumeLimitExceeded();
            volume[route][version] = spent + amountIn;
        }
        amountOut = executor.swap(route, trader, amountIn, minOut, deadline);
        if (amountOut < minOut) revert InsufficientOutput();

        emit SwapExecuted(route, trader, amountIn, amountOut);
    }
}
