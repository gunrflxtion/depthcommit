// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MigrationRegistry} from "../../src/MigrationRegistry.sol";
import {MigrationGuard} from "../../src/MigrationGuard.sol";
import {DepthCommitRouter} from "../../src/DepthCommitRouter.sol";
import {V4PoolKey, IV4PoolManager, IV4StateView, V4RouteExecutor} from "../../src/V4RouteExecutor.sol";

import {MockRouteToken} from "../../script/fixtures/V4Fixture.sol";

interface ExecutorVm {
    function expectRevert(bytes4 selector) external;
}

contract MockManager is IV4PoolManager, IV4StateView {
    address private locker;
    MockRouteToken private synced;
    uint256 private reserve;
    uint256 private debt;
    uint256 private credit;
    bool private partialFill;

    function enablePartialFill() external {
        partialFill = true;
    }

    function poolManager() external view returns (address) {
        return address(this);
    }

    function getSlot0(bytes32) external pure returns (uint160, int24, uint24, uint24) {
        return (1 << 96, -3, 0, 500);
    }

    function getLiquidity(bytes32) external pure returns (uint128) {
        return 100;
    }

    function unlock(bytes calldata data) external returns (bytes memory) {
        require(locker == address(0));
        locker = msg.sender;
        bytes memory result = V4RouteExecutor(locker).unlockCallback(data);
        require(debt == 0 && credit == 0);
        locker = address(0);
        return result;
    }

    function swap(V4PoolKey calldata, SwapParams calldata params, bytes calldata) external returns (int256) {
        require(msg.sender == locker && params.amountSpecified < 0);
        debt = uint256(-params.amountSpecified);
        if (partialFill) --debt;
        credit = debt - 1;
        (int128 delta0, int128 delta1) = params.zeroForOne
            ? (-int128(uint128(debt)), int128(uint128(credit)))
            : (int128(uint128(credit)), -int128(uint128(debt)));
        return int256(delta0) << 128 | int256(uint256(uint128(delta1)));
    }

    function sync(address currency) external {
        require(msg.sender == locker);
        synced = MockRouteToken(currency);
        reserve = synced.balanceOf(address(this));
    }

    function settle() external payable returns (uint256 paid) {
        require(msg.sender == locker);
        paid = synced.balanceOf(address(this)) - reserve;
        debt -= paid;
    }

    function take(address currency, address to, uint256 amount) external {
        require(msg.sender == locker);
        credit -= amount;
        MockRouteToken(currency).transfer(to, amount);
    }
}

contract V4RouteExecutorTest {
    ExecutorVm private constant vm = ExecutorVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    MockManager private manager;
    MigrationRegistry private registry;
    DepthCommitRouter private router;
    MockRouteToken private token0;
    MockRouteToken private token1;

    function setUp() public {
        MockRouteToken a = new MockRouteToken();
        MockRouteToken b = new MockRouteToken();
        (token0, token1) = address(a) < address(b) ? (a, b) : (b, a);
        manager = new MockManager();
        registry = new MigrationRegistry(address(this));
        router = new DepthCommitRouter(new MigrationGuard(registry));
    }

    function route(bool zeroForOne) private returns (V4RouteExecutor executor) {
        executor = new V4RouteExecutor(
            manager,
            manager,
            address(router),
            V4PoolKey(address(token0), address(token1), 500, 10, address(0)),
            zeroForOne
        );
        bytes32 id = executor.routeId();
        registry.configure(id, address(executor), -10, 10, 100);
        registry.setActive(id, true);
        registry.issuePermit(id, address(this), uint64(block.timestamp + 60));
        (MockRouteToken input, MockRouteToken output) = zeroForOne ? (token0, token1) : (token1, token0);
        input.mint(address(this), 10);
        input.approve(address(executor), 10);
        output.mint(address(manager), 9);
    }

    function testSettlesCurrency0ToCurrency1() public {
        bytes32 id = route(true).routeId();
        require(router.swap(id, 1, 10, 9, block.timestamp) == 9);
        require(token0.balanceOf(address(manager)) == 10 && token1.balanceOf(address(this)) == 9);
    }

    function testSettlesCurrency1ToCurrency0() public {
        bytes32 id = route(false).routeId();
        require(router.swap(id, 1, 10, 9, block.timestamp) == 9);
        require(token1.balanceOf(address(manager)) == 10 && token0.balanceOf(address(this)) == 9);
    }

    function testRejectsPartialFillAndDirectExecution() public {
        V4RouteExecutor executor = route(true);
        bytes32 id = executor.routeId();
        vm.expectRevert(V4RouteExecutor.Unauthorized.selector);
        executor.swap(id, address(this), 10, 8, block.timestamp);
        vm.expectRevert(V4RouteExecutor.Unauthorized.selector);
        executor.unlockCallback("");
        manager.enablePartialFill();
        vm.expectRevert(V4RouteExecutor.InvalidSettlement.selector);
        router.swap(id, 1, 10, 8, block.timestamp);
        require(token0.balanceOf(address(this)) == 10 && token1.balanceOf(address(manager)) == 9);
    }
}
