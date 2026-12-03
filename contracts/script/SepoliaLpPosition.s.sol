// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IIntegrationPositions, MockRouteToken, V4Fixture} from "./fixtures/V4Fixture.sol";
import {ISmokePermit2} from "./SepoliaSmoke.s.sol";
import {V4PoolKey, V4RouteExecutor} from "../src/V4RouteExecutor.sol";

contract SepoliaLpPosition is V4Fixture {
    uint256 public immutable tokenId;

    constructor(V4RouteExecutor executor, IIntegrationPositions positions, ISmokePermit2 permit2) {
        require(block.chainid == 11155111);
        (address token0, address token1, uint24 fee, int24 tickSpacing, address hooks) = executor.poolKey();
        V4PoolKey memory key = V4PoolKey(token0, token1, fee, tickSpacing, hooks);
        MockRouteToken(token0).mint(address(this), 1 ether);
        MockRouteToken(token1).mint(address(this), 1 ether);
        uint48 expiry = uint48(block.timestamp + 10 minutes);
        permit2.approve(token0, address(positions), 1 ether, expiry);
        permit2.approve(token1, address(positions), 1 ether, expiry);
        tokenId = mintPosition(positions, key, address(permit2));
        positions.transferFrom(address(this), msg.sender, tokenId);
    }
}
