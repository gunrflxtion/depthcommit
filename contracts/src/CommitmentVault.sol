// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {V4PoolKey} from "./V4RouteExecutor.sol";

interface IV4PositionManager {
    function poolManager() external view returns (address);
    function ownerOf(uint256 tokenId) external view returns (address);
    function transferFrom(address from, address to, uint256 tokenId) external;
    function getPoolAndPositionInfo(uint256 tokenId) external view returns (V4PoolKey memory, uint256);
    function getPositionLiquidity(uint256 tokenId) external view returns (uint128);
}

contract CommitmentVault {
    error InvalidPosition();

    struct Requirement {
        bytes32 poolId;
        int24 lower;
        int24 upper;
        uint128 liquidity;
    }

    struct Lock {
        address owner;
        uint64 unlockAt;
    }

    address public immutable auction;
    IV4PositionManager public immutable positions;
    mapping(uint256 => Lock) public locks;

    event Locked(uint256 indexed tokenId, address indexed owner, uint64 unlockAt);
    event Released(uint256 indexed tokenId, address indexed owner);

    constructor(IV4PositionManager positions_) {
        if (address(positions_).code.length == 0) revert InvalidPosition();
        auction = msg.sender;
        positions = positions_;
    }

    function lock(uint256 tokenId, address owner, Requirement calldata required, uint64 unlockAt) external {
        if (msg.sender != auction || locks[tokenId].owner != address(0) || positions.ownerOf(tokenId) != owner) {
            revert InvalidPosition();
        }

        locks[tokenId] = Lock(owner, unlockAt);
        positions.transferFrom(owner, address(this), tokenId);
        (V4PoolKey memory key, uint256 info) = positions.getPoolAndPositionInfo(tokenId);
        int24 lower = int24(uint24(info >> 8));
        int24 upper = int24(uint24(info >> 32));
        if (
            positions.ownerOf(tokenId) != address(this) || keccak256(abi.encode(key)) != required.poolId
                || lower > required.lower || upper < required.upper
                || positions.getPositionLiquidity(tokenId) < required.liquidity
        ) revert InvalidPosition();

        emit Locked(tokenId, owner, unlockAt);
    }

    function release(uint256 tokenId) external {
        Lock memory position = locks[tokenId];
        if (position.owner != msg.sender || block.timestamp < position.unlockAt) revert InvalidPosition();
        delete locks[tokenId];
        positions.transferFrom(address(this), msg.sender, tokenId);
        emit Released(tokenId, msg.sender);
    }
}
