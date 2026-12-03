// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IIntegrationManager, IIntegrationPositions, MockRouteToken, V4Fixture} from "./fixtures/V4Fixture.sol";
import {V4PoolKey, V4RouteExecutor} from "../src/V4RouteExecutor.sol";
import {DepthCommitRouter} from "../src/DepthCommitRouter.sol";
import {LiquidityAuction} from "../src/LiquidityAuction.sol";

interface ISmokePermit2 {
    function approve(address token, address spender, uint160 amount, uint48 expiration) external;
}

contract SepoliaSmoke is V4Fixture {
    address public immutable operator;
    IIntegrationPositions public immutable positions;
    uint256 public immutable tokenId;
    V4PoolKey private key;

    modifier onlyOperator() {
        require(msg.sender == operator);
        _;
    }

    constructor(IIntegrationManager manager, IIntegrationPositions positions_, ISmokePermit2 permit2) {
        require(block.chainid == 11155111);
        operator = msg.sender;
        positions = positions_;
        MockRouteToken a = new MockRouteToken();
        MockRouteToken b = new MockRouteToken();
        (MockRouteToken token0, MockRouteToken token1) = address(a) < address(b) ? (a, b) : (b, a);
        key = V4PoolKey(address(token0), address(token1), 500, 10, address(0));
        manager.initialize(key, 1 << 96);
        token0.mint(address(this), 1 ether);
        token1.mint(address(this), 1 ether);
        uint48 expiry = uint48(block.timestamp + 10 minutes);
        permit2.approve(address(token0), address(positions_), 1 ether, expiry);
        permit2.approve(address(token1), address(positions_), 1 ether, expiry);
        tokenId = mintPosition(positions_, key, address(permit2));
    }

    function poolKey() external view returns (V4PoolKey memory) {
        return key;
    }

    function bid(LiquidityAuction auction, uint256 id) external payable onlyOperator {
        auction.bid{value: msg.value}(id, 50, address(0));
    }

    function lock(LiquidityAuction auction, uint256 id) external onlyOperator {
        auction.advance(id);
        positions.approve(address(auction.vault()), tokenId);
        auction.activate(id, tokenId);
    }

    function swap(DepthCommitRouter router, V4RouteExecutor executor, uint64 version) external onlyOperator {
        MockRouteToken(key.currency0).approve(address(executor), 1e12);
        uint256 received = router.swap(executor.routeId(), version, 1e12, 9e11, block.timestamp);
        require(received >= 9e11);
    }
}
