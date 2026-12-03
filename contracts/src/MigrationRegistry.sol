// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IRouteCommitment {
    function covers(uint256 auctionId, address manager, bytes32 poolId, int24 lower, int24 upper)
        external
        view
        returns (bool);
}

interface IRouteAssets {
    function assets(bytes32 route) external view returns (address input, address output);
}

interface IPoolRoute {
    function manager() external view returns (address);
    function poolId() external view returns (bytes32);
}

contract MigrationRegistry {
    error Unauthorized();
    error InvalidConfiguration();
    error RouteUnavailable();

    uint256 public constant MAX_PERMIT_LIFETIME = 15 minutes;
    address public immutable treasury;

    struct Policy {
        address executor;
        uint64 version;
        int24 minTick;
        int24 maxTick;
        uint128 minLiquidity;
        bool active;
    }

    struct Routing {
        IRouteCommitment commitment;
        uint256 auctionId;
        uint256 volumeLimit;
        bytes32 fallbackRoute;
    }

    struct Permit {
        uint64 version;
        uint64 expiresAt;
    }

    mapping(bytes32 => Policy) private policies;
    mapping(bytes32 => Routing) private routing;
    mapping(bytes32 => mapping(address => Permit)) private permits;

    event PolicyConfigured(
        bytes32 indexed route, address indexed executor, int24 minTick, int24 maxTick, uint128 minLiquidity
    );
    event PolicyUpdated(bytes32 indexed route, uint64 version, bool active);
    event RoutingUpdated(bytes32 indexed route, uint256 auctionId, uint256 volumeLimit, bytes32 fallbackRoute);
    event PermitIssued(bytes32 indexed route, address indexed trader, uint64 version, uint64 expiresAt);

    constructor(address treasury_) {
        if (treasury_ == address(0)) revert InvalidConfiguration();
        treasury = treasury_;
    }

    modifier onlyTreasury() {
        if (msg.sender != treasury) revert Unauthorized();
        _;
    }

    function configure(bytes32 route, address executor, int24 minTick, int24 maxTick, uint128 minLiquidity)
        external
        onlyTreasury
    {
        if (executor.code.length == 0 || minTick > maxTick || minLiquidity == 0) revert InvalidConfiguration();

        uint64 version = policies[route].version + 1;
        policies[route] = Policy(executor, version, minTick, maxTick, minLiquidity, false);
        delete routing[route];
        emit PolicyConfigured(route, executor, minTick, maxTick, minLiquidity);
        emit PolicyUpdated(route, version, false);
    }

    function configureRouting(bytes32 route, Routing calldata settings) external onlyTreasury {
        Policy storage policy = policies[route];
        if (policy.executor == address(0)) revert InvalidConfiguration();
        if (settings.fallbackRoute != bytes32(0)) {
            if (route == settings.fallbackRoute || !routesShareAssets(route, settings.fallbackRoute)) {
                revert InvalidConfiguration();
            }
        }
        if (address(settings.commitment) != address(0)) {
            bytes32 poolId = IPoolRoute(policy.executor).poolId();
            if (!settings.commitment
                    .covers(
                        settings.auctionId,
                        IPoolRoute(policy.executor).manager(),
                        poolId,
                        policy.minTick,
                        policy.maxTick
                    )) {
                revert InvalidConfiguration();
            }
        } else if (settings.auctionId != 0) {
            revert InvalidConfiguration();
        }
        routing[route] = settings;
        ++policy.version;
        emit PolicyUpdated(route, policy.version, policy.active);
        emit RoutingUpdated(route, settings.auctionId, settings.volumeLimit, settings.fallbackRoute);
    }

    function routesShareAssets(bytes32 route, bytes32 alternate) public view returns (bool) {
        address primaryExecutor = policies[route].executor;
        address alternateExecutor = policies[alternate].executor;
        if (primaryExecutor == address(0) || alternateExecutor == address(0)) return false;

        (address input, address output) = IRouteAssets(primaryExecutor).assets(route);
        (address alternateInput, address alternateOutput) = IRouteAssets(alternateExecutor).assets(alternate);
        return input == alternateInput && output == alternateOutput;
    }

    function getRouting(bytes32 route) external view returns (Routing memory) {
        return routing[route];
    }

    function setActive(bytes32 route, bool active) external onlyTreasury {
        Policy storage policy = policies[route];
        if (policy.executor == address(0)) revert RouteUnavailable();
        if (policy.active == active) return;

        policy.active = active;
        if (!active) ++policy.version;
        emit PolicyUpdated(route, policy.version, active);
    }

    function issuePermit(bytes32 route, address trader, uint64 expiresAt) external onlyTreasury {
        Policy storage policy = policies[route];
        if (!policy.active) revert RouteUnavailable();
        if (trader == address(0) || expiresAt <= block.timestamp || expiresAt > block.timestamp + MAX_PERMIT_LIFETIME) {
            revert InvalidConfiguration();
        }

        permits[route][trader] = Permit(policy.version, expiresAt);
        emit PermitIssued(route, trader, policy.version, expiresAt);
    }

    function getPolicy(bytes32 route) external view returns (Policy memory) {
        return policies[route];
    }

    function getPermit(bytes32 route, address trader) external view returns (Permit memory) {
        return permits[route][trader];
    }
}
