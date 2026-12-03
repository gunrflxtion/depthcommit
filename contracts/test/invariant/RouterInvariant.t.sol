// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MigrationRegistry} from "../../src/MigrationRegistry.sol";
import {MigrationGuard} from "../../src/MigrationGuard.sol";
import {DepthCommitRouter} from "../../src/DepthCommitRouter.sol";
import {MockExecutor} from "../unit/DepthCommitRouter.t.sol";

contract RouterHandler {
    bytes32 public constant ROUTE = keccak256("invariant route");
    uint256 public constant LIMIT = 100;

    MigrationRegistry public immutable registry;
    DepthCommitRouter public immutable router;
    bool public violation;
    uint64 public staleVersion;

    constructor() {
        registry = new MigrationRegistry(address(this));
        router = new DepthCommitRouter(new MigrationGuard(registry));
        registry.configure(ROUTE, address(new MockExecutor()), -10, 10, 100);
        MigrationRegistry.Routing memory settings;
        settings.volumeLimit = LIMIT;
        registry.configureRouting(ROUTE, settings);
        registry.setActive(ROUTE, true);
        refresh();
    }

    function pause() external {
        if (registry.getPolicy(ROUTE).active) staleVersion = registry.getPolicy(ROUTE).version;
        registry.setActive(ROUTE, false);
    }

    function resume() external {
        registry.setActive(ROUTE, true);
        refresh();
    }

    function trySwap(uint8 rawAmount, bool stale) external {
        MigrationRegistry.Policy memory policy = registry.getPolicy(ROUTE);
        uint64 version = stale ? staleVersion : policy.version;
        uint256 amount = uint256(rawAmount) + 1;
        uint256 used = router.volume(ROUTE, policy.version);

        bool shouldExecute = policy.active && version == policy.version && amount <= LIMIT - used;
        try router.swap(ROUTE, version, amount, amount, block.timestamp) {
            if (!shouldExecute || router.volume(ROUTE, version) != used + amount) violation = true;
        } catch {
            if (shouldExecute || router.volume(ROUTE, policy.version) != used) violation = true;
        }
    }

    function refresh() private {
        registry.issuePermit(ROUTE, address(this), uint64(block.timestamp + 60));
    }
}

contract RouterInvariantTest {
    RouterHandler private handler;

    function setUp() public {
        handler = new RouterHandler();
    }

    function targetContracts() external view returns (address[] memory selected) {
        selected = new address[](1);
        selected[0] = address(handler);
    }

    function invariantCannotSpendPausedStaleOrExhaustedCanary() external view {
        require(!handler.violation());
    }
}
