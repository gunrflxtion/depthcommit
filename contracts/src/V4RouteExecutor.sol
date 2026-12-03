// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IRouteExecutor} from "./MigrationGuard.sol";

struct V4PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

interface IV4PoolManager {
    struct SwapParams {
        bool zeroForOne;
        int256 amountSpecified;
        uint160 sqrtPriceLimitX96;
    }

    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(V4PoolKey calldata key, SwapParams calldata params, bytes calldata hookData) external returns (int256);
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
}

interface IV4StateView {
    function poolManager() external view returns (address);
    function getSlot0(bytes32 poolId) external view returns (uint160, int24, uint24, uint24);
    function getLiquidity(bytes32 poolId) external view returns (uint128);
}

interface IERC20RouteToken {
    function balanceOf(address account) external view returns (uint256);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

contract V4RouteExecutor is IRouteExecutor {
    error InvalidRoute();
    error Unauthorized();
    error InvalidSettlement();

    IV4PoolManager public immutable manager;
    IV4StateView public immutable stateView;
    address public immutable router;
    bool public immutable zeroForOne;
    bytes32 public immutable poolId;
    bytes32 public immutable routeId;
    V4PoolKey public poolKey;

    constructor(
        IV4PoolManager manager_,
        IV4StateView stateView_,
        address router_,
        V4PoolKey memory key,
        bool zeroForOne_
    ) {
        if (
            key.currency0.code.length == 0 || key.currency1.code.length == 0 || key.currency0 >= key.currency1
                || key.hooks != address(0) || key.tickSpacing <= 0 || address(manager_).code.length == 0
                || router_.code.length == 0 || stateView_.poolManager() != address(manager_)
        ) revert InvalidRoute();

        manager = manager_;
        stateView = stateView_;
        router = router_;
        zeroForOne = zeroForOne_;
        poolKey = key;
        poolId = keccak256(abi.encode(key));
        routeId = keccak256(abi.encode(address(manager_), poolId, zeroForOne_));
    }

    function assets(bytes32 route) external view returns (address input, address output) {
        if (route != routeId) revert InvalidRoute();
        return swapAssets();
    }

    function swapAssets() private view returns (address input, address output) {
        return zeroForOne ? (poolKey.currency0, poolKey.currency1) : (poolKey.currency1, poolKey.currency0);
    }

    function poolState(bytes32 route) external view returns (int24 tick, uint128 activeLiquidity) {
        if (route != routeId) revert InvalidRoute();
        (, tick,,) = stateView.getSlot0(poolId);
        activeLiquidity = stateView.getLiquidity(poolId);
    }

    function swap(bytes32 route, address trader, uint256 amountIn, uint256 minOut, uint256 deadline)
        external
        returns (uint256 amountOut)
    {
        if (msg.sender != router) revert Unauthorized();
        if (route != routeId || block.timestamp > deadline || amountIn > uint256(uint128(type(int128).max))) {
            revert InvalidRoute();
        }
        return abi.decode(manager.unlock(abi.encode(trader, amountIn, minOut)), (uint256));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert Unauthorized();

        (address trader, uint256 amountIn, uint256 minOut) = abi.decode(data, (address, uint256, uint256));
        uint128 credit = executeSwap(amountIn, minOut);
        (address input, address output) = swapAssets();
        manager.sync(input);
        (bool ok, bytes memory result) =
            input.call(abi.encodeCall(IERC20RouteToken.transferFrom, (trader, address(manager), amountIn)));
        if (!ok || (result.length != 0 && !abi.decode(result, (bool)))) revert InvalidSettlement();
        if (manager.settle() != amountIn) revert InvalidSettlement();

        uint256 beforeBalance = IERC20RouteToken(output).balanceOf(trader);
        manager.take(output, trader, credit);
        uint256 received = IERC20RouteToken(output).balanceOf(trader) - beforeBalance;
        if (received < minOut) revert InvalidSettlement();
        return abi.encode(received);
    }

    function executeSwap(uint256 amountIn, uint256 minOut) private returns (uint128) {
        bool direction = zeroForOne;
        uint160 limit = direction ? 4295128740 : 1461446703485210103287273052203988822378723970341;
        int256 delta = manager.swap(poolKey, IV4PoolManager.SwapParams(direction, -int256(amountIn), limit), "");
        (int128 delta0, int128 delta1) = (int128(delta >> 128), int128(delta));
        (int128 debt, int128 credit) = direction ? (delta0, delta1) : (delta1, delta0);
        if (int256(debt) != -int256(amountIn) || credit <= 0 || uint128(credit) < minOut) revert InvalidSettlement();
        return uint128(credit);
    }
}
