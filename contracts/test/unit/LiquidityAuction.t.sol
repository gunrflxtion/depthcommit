// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {CommitmentVault, IV4PositionManager} from "../../src/CommitmentVault.sol";
import {LiquidityAuction} from "../../src/LiquidityAuction.sol";
import {V4PoolKey} from "../../src/V4RouteExecutor.sol";

interface AuctionVm {
    function expectRevert(bytes4 selector) external;
    function warp(uint256 timestamp) external;
    function prank(address sender) external;
    function deal(address account, uint256 balance) external;
}

contract MockPositions is IV4PositionManager {
    address public immutable poolManager = address(7);
    mapping(uint256 => address) public ownerOf;
    uint128 private liquidity = 100;

    function mint(uint256 tokenId, address owner) external {
        ownerOf[tokenId] = owner;
    }

    function transferFrom(address from, address to, uint256 tokenId) external {
        require(ownerOf[tokenId] == from);
        ownerOf[tokenId] = to;
    }

    function getPoolAndPositionInfo(uint256) external pure returns (V4PoolKey memory, uint256) {
        return (V4PoolKey(address(1), address(2), 500, 10, address(0)), uint256(uint24(int24(-20))) << 8 | 20 << 32);
    }

    function setLiquidity(uint128 value) external {
        liquidity = value;
    }

    function getPositionLiquidity(uint256) external view returns (uint128) {
        return liquidity;
    }
}

contract LiquidityAuctionTest {
    AuctionVm private constant vm = AuctionVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant FIRST = address(11);
    address private constant SECOND = address(12);
    address private constant THIRD = address(13);
    address payable private constant RECIPIENT = payable(address(14));

    function testDefaultReplacementEscrowAndUnlock() public {
        MockPositions positions = new MockPositions();
        positions.mint(1, SECOND);
        LiquidityAuction auction = new LiquidityAuction(address(this), positions);
        CommitmentVault vault = auction.vault();
        (V4PoolKey memory key,) = positions.getPoolAndPositionInfo(1);
        bytes32 poolId = keccak256(abi.encode(key));
        uint64 start = uint64(block.timestamp);
        uint256 id = auction.open{value: 100}(
            LiquidityAuction.Terms(CommitmentVault.Requirement(poolId, -10, 10, 100), start + 5, 5, start + 20, 30, 10)
        );

        vm.deal(SECOND, 10);
        vm.prank(SECOND);
        auction.bid{value: 10}(id, 30, address(0));
        vm.deal(THIRD, 10);
        vm.prank(THIRD);
        auction.bid{value: 10}(id, 30, SECOND);
        vm.deal(FIRST, 10);
        vm.prank(FIRST);
        auction.bid{value: 10}(id, 20, address(0));

        vm.warp(start + 5);
        auction.advance(id);
        require(auction.getAuction(id).head == FIRST);
        vm.warp(start + 10);
        auction.advance(id);
        require(auction.getAuction(id).head == SECOND);
        require(auction.credit(address(this)) == 10);

        positions.setLiquidity(99);
        vm.expectRevert(CommitmentVault.InvalidPosition.selector);
        vm.prank(SECOND);
        auction.activate(id, 1);
        require(
            positions.ownerOf(1) == SECOND && auction.getAuction(id).stage == LiquidityAuction.Stage.AwaitingPosition
        );

        positions.setLiquidity(100);
        vm.prank(SECOND);
        auction.activate(id, 1);
        vm.prank(THIRD);
        auction.reclaimBond(id);
        require(auction.credit(THIRD) == 10);

        require(positions.ownerOf(1) == address(vault));
        require(auction.covers(id, positions.poolManager(), poolId, -10, 9));
        require(!auction.covers(id, address(8), poolId, -10, 9));
        require(!auction.covers(id, positions.poolManager(), poolId, -10, 10));
        vm.expectRevert(CommitmentVault.InvalidPosition.selector);
        vm.prank(SECOND);
        vault.release(1);

        vm.warp(start + 40);
        require(!auction.covers(id, positions.poolManager(), poolId, -10, 9));
        auction.complete(id);
        require(auction.credit(SECOND) == 40 && auction.credit(address(this)) == 80);
        vm.prank(SECOND);
        vault.release(1);
        require(positions.ownerOf(1) == SECOND);

        vm.prank(SECOND);
        auction.withdraw(RECIPIENT);
        vm.prank(THIRD);
        auction.withdraw(RECIPIENT);
        auction.withdraw(RECIPIENT);
        require(RECIPIENT.balance == 130 && address(auction).balance == 0);
        vm.expectRevert(LiquidityAuction.TransferFailed.selector);
        vm.prank(SECOND);
        auction.withdraw(RECIPIENT);
    }
}
