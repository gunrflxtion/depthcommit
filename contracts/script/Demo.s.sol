// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MigrationRegistry, IRouteCommitment} from "../src/MigrationRegistry.sol";
import {MigrationGuard} from "../src/MigrationGuard.sol";
import {DepthCommitRouter} from "../src/DepthCommitRouter.sol";
import {V4PoolKey, IV4StateView, V4RouteExecutor} from "../src/V4RouteExecutor.sol";
import {CommitmentVault} from "../src/CommitmentVault.sol";
import {LiquidityAuction} from "../src/LiquidityAuction.sol";
import {
    IIntegrationManager,
    IIntegrationPositions,
    LocalTokenAllowance,
    MockRouteToken,
    V4Fixture
} from "./fixtures/V4Fixture.sol";

interface DemoVm {
    function envBytes(string calldata name) external view returns (bytes memory);
    function startBroadcast() external;
    function stopBroadcast() external;
}

contract DemoScenario is V4Fixture {
    MigrationRegistry public registry;
    DepthCommitRouter public router;
    LiquidityAuction public auction;
    V4RouteExecutor public executor;
    V4RouteExecutor public fallbackExecutor;
    uint256 public immutable tokenId;
    uint256 public auctionId;
    MockRouteToken private immutable input;
    IIntegrationPositions private immutable positions;
    address private immutable operator;
    V4PoolKey private key;
    bool private started;

    constructor(IIntegrationManager manager, IIntegrationPositions positions_, address allowance) {
        operator = msg.sender;
        positions = positions_;
        MockRouteToken a = new MockRouteToken();
        MockRouteToken b = new MockRouteToken();
        (MockRouteToken token0, MockRouteToken token1) = address(a) < address(b) ? (a, b) : (b, a);
        input = token0;
        key = V4PoolKey(address(token0), address(token1), 500, 10, address(0));
        manager.initialize(key, 1 << 96);
        token0.mint(address(this), 1 ether);
        token1.mint(address(this), 1 ether);
        tokenId = mintPosition(positions, key, allowance);
        V4PoolKey memory alternate = fallbackPoolKey();
        manager.initialize(alternate, 1 << 96);
        mintPosition(positions, alternate, allowance);
    }

    function poolKey() external view returns (V4PoolKey memory) {
        return key;
    }

    function fallbackPoolKey() public view returns (V4PoolKey memory alternate) {
        alternate = key;
        alternate.fee = 3000;
    }

    function prepare(
        MigrationRegistry registry_,
        DepthCommitRouter router_,
        LiquidityAuction auction_,
        V4RouteExecutor executor_,
        V4RouteExecutor fallbackExecutor_
    ) external payable {
        require(msg.sender == operator && address(auction) == address(0));
        registry = registry_;
        router = router_;
        auction = auction_;
        executor = executor_;
        fallbackExecutor = fallbackExecutor_;
        registry.configure(executor.routeId(), address(executor), -120, 119, 1 ether);

        registry.configure(fallbackExecutor.routeId(), address(fallbackExecutor), -120, 119, 1 ether);
        registry.setActive(fallbackExecutor.routeId(), true);

        uint64 begin = uint64(block.timestamp) + 15;
        auctionId = auction.open{value: 100}(
            LiquidityAuction.Terms(
                CommitmentVault.Requirement(executor.poolId(), -120, 120, 1 ether), begin, 60, begin + 180, 1 days, 10
            )
        );
        auction.bid{value: 10}(auctionId, 50, address(0));
        positions.approve(address(auction.vault()), tokenId);
    }

    function activateAndSwap() external {
        require(msg.sender == operator && !started);
        started = true;
        auction.advance(auctionId);
        auction.activate(auctionId, tokenId);
        bytes32 route = executor.routeId();
        bytes32 fallbackRoute = fallbackExecutor.routeId();
        registry.configureRouting(
            route, MigrationRegistry.Routing(IRouteCommitment(address(auction)), auctionId, 2e12, fallbackRoute)
        );
        registry.setActive(route, true);
        uint64 expiration = uint64(block.timestamp + 10 minutes);
        registry.issuePermit(route, address(this), expiration);
        registry.issuePermit(fallbackRoute, address(this), expiration);
        input.approve(address(fallbackExecutor), 2e12);
        input.approve(address(executor), 2e12);
        router.swap(route, 2, 1e12, 9e11, block.timestamp);
    }

    function drillRollback() external {
        require(msg.sender == operator && started);
        bytes32 primary = executor.routeId();
        registry.setActive(primary, false);
        verifyOldPermit(primary, MigrationGuard.RouteInactive.selector);

        registry.setActive(primary, true);
        registry.issuePermit(primary, address(this), uint64(block.timestamp + 10 minutes));
        verifyOldPermit(primary, MigrationGuard.InvalidPermit.selector);
        registry.setActive(primary, false);

        bytes32 alternate = fallbackExecutor.routeId();
        uint256 primaryVolume = router.volume(primary, 2);
        uint256 output = router.swapWithFallback(primary, 2, alternate, 1, 1e12, 9e11, block.timestamp);
        require(output >= 9e11 && router.volume(primary, 2) == primaryVolume);
    }

    function verifyOldPermit(bytes32 route, bytes4 expected) private {
        try router.swap(route, 2, 1e12, 9e11, block.timestamp) {
            revert();
        } catch (bytes memory reason) {
            require(bytes4(reason) == expected);
        }
    }
}

contract Demo {
    DemoVm private constant vm = DemoVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function deploy(bytes memory creationCode, bytes memory args) private returns (address target) {
        bytes memory initCode = abi.encodePacked(creationCode, args);
        assembly ("memory-safe") {
            target := create(0, add(initCode, 32), mload(initCode))
        }
        require(target != address(0));
    }

    function run() external returns (address scenario) {
        require(block.chainid == 31337);
        bytes memory managerCode = vm.envBytes("DEPTHCOMMIT_V4_MANAGER_BYTECODE");
        bytes memory stateCode = vm.envBytes("DEPTHCOMMIT_V4_STATE_VIEW_BYTECODE");
        bytes memory positionsCode = vm.envBytes("DEPTHCOMMIT_V4_POSITION_MANAGER_BYTECODE");

        vm.startBroadcast();
        IIntegrationManager manager = IIntegrationManager(deploy(managerCode, abi.encode(tx.origin)));
        IV4StateView stateView = IV4StateView(deploy(stateCode, abi.encode(address(manager))));
        address allowance = address(new LocalTokenAllowance());
        IIntegrationPositions positions = IIntegrationPositions(
            deploy(positionsCode, abi.encode(address(manager), allowance, uint256(100_000), address(0), address(0)))
        );
        DemoScenario fixture = new DemoScenario(manager, positions, allowance);
        prepare(fixture, manager, stateView, positions);
        scenario = address(fixture);
        vm.stopBroadcast();
    }

    function prepare(
        DemoScenario fixture,
        IIntegrationManager manager,
        IV4StateView stateView,
        IIntegrationPositions positions
    ) private {
        MigrationRegistry registry = new MigrationRegistry(address(fixture));
        MigrationGuard guard = new MigrationGuard(registry);
        DepthCommitRouter router = new DepthCommitRouter(guard);
        LiquidityAuction auction = new LiquidityAuction(address(fixture), positions);
        V4RouteExecutor executor = new V4RouteExecutor(manager, stateView, address(router), fixture.poolKey(), true);
        V4RouteExecutor alternate =
            new V4RouteExecutor(manager, stateView, address(router), fixture.fallbackPoolKey(), true);
        fixture.prepare{value: 110}(registry, router, auction, executor, alternate);
    }
}
