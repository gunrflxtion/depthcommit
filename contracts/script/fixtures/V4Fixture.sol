// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {V4PoolKey, IV4PoolManager} from "../../src/V4RouteExecutor.sol";
import {IV4PositionManager} from "../../src/CommitmentVault.sol";

interface IIntegrationManager is IV4PoolManager {
    function initialize(V4PoolKey calldata key, uint160 sqrtPriceX96) external returns (int24);
}

interface IIntegrationPositions is IV4PositionManager {
    function nextTokenId() external view returns (uint256);
    function approve(address spender, uint256 tokenId) external;
    function modifyLiquidities(bytes calldata data, uint256 deadline) external payable;
}

contract LocalTokenAllowance {
    function transferFrom(address from, address to, uint160 amount, address token) external {
        require(MockRouteToken(token).transferFrom(from, to, amount));
    }
}

contract MockRouteToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address recipient, uint256 amount) external {
        balanceOf[recipient] += amount;
    }

    function approve(address spender, uint256 amount) external {
        allowance[msg.sender][spender] = amount;
    }

    function transfer(address to, uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

abstract contract V4Fixture {
    function mintPosition(IIntegrationPositions positions, V4PoolKey memory key, address allowance)
        internal
        returns (uint256 tokenId)
    {
        MockRouteToken(key.currency0).approve(allowance, 1 ether);
        MockRouteToken(key.currency1).approve(allowance, 1 ether);
        tokenId = positions.nextTokenId();

        bytes memory actions = hex"020d"; // MINT_POSITION, SETTLE_PAIR
        bytes[] memory params = new bytes[](2);
        params[0] =
            abi.encode(key, int24(-120), int24(120), 1 ether, uint128(1 ether), uint128(1 ether), address(this), "");
        params[1] = abi.encode(key.currency0, key.currency1);
        positions.modifyLiquidities(abi.encode(actions, params), block.timestamp);
    }
}
