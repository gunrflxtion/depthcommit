// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MigrationRegistry, IPoolRoute, IRouteAssets} from "./MigrationRegistry.sol";

interface IRouteExecutor is IRouteAssets {
    function poolState(bytes32 route) external view returns (int24 tick, uint128 activeLiquidity);

    function swap(bytes32 route, address trader, uint256 amountIn, uint256 minOut, uint256 deadline)
        external
        returns (uint256 amountOut);
}

contract MigrationGuard {
    error RouteInactive();
    error InvalidPermit();
    error PoolOutsidePolicy();
    error CommitmentUnavailable();

    MigrationRegistry public immutable registry;

    constructor(MigrationRegistry registry_) {
        registry = registry_;
    }

    function validate(bytes32 route, address trader, uint64 permitVersion)
        external
        view
        returns (IRouteExecutor executor, uint256 volumeLimit)
    {
        MigrationRegistry.Policy memory policy = registry.getPolicy(route);
        if (!policy.active) revert RouteInactive();

        MigrationRegistry.Permit memory permit = registry.getPermit(route, trader);
        if (permit.version != policy.version || permitVersion != policy.version || block.timestamp >= permit.expiresAt)
        {
            revert InvalidPermit();
        }

        MigrationRegistry.Routing memory settings = registry.getRouting(route);
        if (!hasCommitment(policy, settings)) revert CommitmentUnavailable();
        volumeLimit = settings.volumeLimit;
        executor = IRouteExecutor(policy.executor);
        (int24 tick, uint128 activeLiquidity) = executor.poolState(route);
        if (tick < policy.minTick || tick > policy.maxTick || activeLiquidity < policy.minLiquidity) {
            revert PoolOutsidePolicy();
        }
    }

    function routeCommitmentAvailable(bytes32 route) external view returns (bool) {
        return hasCommitment(registry.getPolicy(route), registry.getRouting(route));
    }

    function hasCommitment(MigrationRegistry.Policy memory policy, MigrationRegistry.Routing memory settings)
        private
        view
        returns (bool)
    {
        if (address(settings.commitment) == address(0)) return true;
        IPoolRoute target = IPoolRoute(policy.executor);
        return settings.commitment
            .covers(settings.auctionId, target.manager(), target.poolId(), policy.minTick, policy.maxTick);
    }
}
