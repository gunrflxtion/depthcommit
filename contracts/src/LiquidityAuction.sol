// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {CommitmentVault, IV4PositionManager} from "./CommitmentVault.sol";

contract LiquidityAuction {
    error InvalidTerms();
    error InvalidBid();
    error InvalidStage();
    error TransferFailed();

    enum Stage {
        Unknown,
        Bidding,
        AwaitingPosition,
        Locked,
        Closed
    }

    struct Terms {
        CommitmentVault.Requirement position;
        uint64 bidEnd;
        uint64 activationWindow;
        uint64 recruitmentEnd;
        uint64 lockDuration;
        uint128 bond;
    }

    struct Auction {
        Terms terms;
        Stage stage;
        uint256 budget;
        address head;
        uint64 deadline;
    }

    struct Bid {
        uint256 price;
        address next;
        uint128 bond;
    }

    address public immutable treasury;
    CommitmentVault public immutable vault;
    uint256 public count;
    mapping(uint256 => Auction) private auctions;
    mapping(uint256 => mapping(address => Bid)) public bids;
    mapping(address => uint256) public credit;

    event Opened(uint256 indexed id, bytes32 indexed poolId, uint256 budget);
    event BidPlaced(uint256 indexed id, address indexed bidder, uint256 price);
    event Selected(uint256 indexed id, address indexed bidder, uint64 deadline);
    event Defaulted(uint256 indexed id, address indexed bidder, uint256 bond);
    event Activated(uint256 indexed id, address indexed bidder, uint256 indexed tokenId, uint64 unlockAt);
    event RefundClaimed(uint256 indexed id, address indexed bidder, uint256 bond);
    event Withdrawn(address indexed account, address indexed recipient, uint256 amount);
    event Closed(uint256 indexed id, address indexed winner, uint256 reward);

    constructor(address treasury_, IV4PositionManager positions) {
        if (treasury_ == address(0)) revert InvalidTerms();
        treasury = treasury_;
        vault = new CommitmentVault(positions);
    }

    function getAuction(uint256 id) external view returns (Auction memory) {
        return auctions[id];
    }

    function covers(uint256 id, address manager, bytes32 poolId, int24 lower, int24 upper)
        external
        view
        returns (bool)
    {
        Auction storage auction = auctions[id];
        CommitmentVault.Requirement storage position = auction.terms.position;
        return manager == vault.positions().poolManager() && auction.stage == Stage.Locked
            && block.timestamp < auction.deadline && position.poolId == poolId && position.lower <= lower
            && position.upper > upper;
    }

    function open(Terms calldata terms) external payable returns (uint256 id) {
        if (
            msg.sender != treasury || msg.value == 0 || terms.bidEnd <= block.timestamp || terms.activationWindow == 0
                || uint256(terms.bidEnd) + terms.activationWindow > terms.recruitmentEnd || terms.lockDuration == 0
                || uint256(terms.recruitmentEnd) + terms.lockDuration > type(uint64).max || terms.bond == 0
                || terms.position.lower >= terms.position.upper || terms.position.liquidity == 0
        ) revert InvalidTerms();

        id = ++count;
        Auction storage auction = auctions[id];
        auction.terms = terms;
        auction.stage = Stage.Bidding;
        auction.budget = msg.value;
        emit Opened(id, terms.position.poolId, msg.value);
    }

    function bid(uint256 id, uint256 price, address previous) external payable {
        Auction storage auction = auctions[id];
        if (auction.stage != Stage.Bidding || block.timestamp >= auction.terms.bidEnd) revert InvalidStage();

        mapping(address => Bid) storage book = bids[id];
        if (book[msg.sender].bond != 0 || msg.value != auction.terms.bond || price > auction.budget) {
            revert InvalidBid();
        }

        address next = auction.head;
        if (previous != address(0)) {
            Bid storage prior = book[previous];
            if (prior.bond == 0 || prior.price > price) revert InvalidBid();
            next = prior.next;
        }
        if (next != address(0) && book[next].price <= price) revert InvalidBid();

        book[msg.sender] = Bid(price, next, auction.terms.bond);
        if (previous == address(0)) auction.head = msg.sender;
        else book[previous].next = msg.sender;
        emit BidPlaced(id, msg.sender, price);
    }

    function advance(uint256 id) external {
        Auction storage auction = auctions[id];
        if (auction.stage == Stage.AwaitingPosition && block.timestamp >= auction.deadline) {
            address failed = auction.head;
            Bid storage defaulted = bids[id][failed];
            credit[treasury] += defaulted.bond;
            emit Defaulted(id, failed, defaulted.bond);
            auction.head = defaulted.next;
            delete bids[id][failed];
        } else if (auction.stage != Stage.Bidding || block.timestamp < auction.terms.bidEnd) {
            revert InvalidStage();
        }

        uint256 deadline = block.timestamp + auction.terms.activationWindow;
        if (auction.head == address(0) || deadline > auction.terms.recruitmentEnd) {
            auction.stage = Stage.Closed;
            credit[treasury] += auction.budget;
            emit Closed(id, address(0), 0);
            return;
        }

        auction.stage = Stage.AwaitingPosition;
        auction.deadline = uint64(deadline);
        emit Selected(id, auction.head, auction.deadline);
    }

    function activate(uint256 id, uint256 tokenId) external {
        Auction storage auction = auctions[id];
        if (
            auction.stage != Stage.AwaitingPosition || auction.head != msg.sender || block.timestamp >= auction.deadline
        ) {
            revert InvalidStage();
        }

        uint64 unlockAt = uint64(block.timestamp) + auction.terms.lockDuration;
        auction.stage = Stage.Locked;
        auction.deadline = unlockAt;
        vault.lock(tokenId, msg.sender, auction.terms.position, unlockAt);
        emit Activated(id, msg.sender, tokenId, unlockAt);
    }

    function complete(uint256 id) external {
        Auction storage auction = auctions[id];
        if (auction.stage != Stage.Locked || block.timestamp < auction.deadline) revert InvalidStage();

        auction.stage = Stage.Closed;
        address winner = auction.head;
        Bid memory winning = bids[id][winner];
        delete bids[id][winner];
        credit[winner] += winning.price + winning.bond;
        credit[treasury] += auction.budget - winning.price;
        emit Closed(id, winner, winning.price);
    }

    function reclaimBond(uint256 id) external {
        Auction storage auction = auctions[id];
        if (auction.stage != Stage.Closed && (auction.stage != Stage.Locked || auction.head == msg.sender)) {
            revert InvalidStage();
        }

        uint256 bond = bids[id][msg.sender].bond;
        if (bond == 0) revert InvalidBid();
        delete bids[id][msg.sender];
        credit[msg.sender] += bond;
        emit RefundClaimed(id, msg.sender, bond);
    }

    function withdraw(address payable recipient) external {
        uint256 amount = credit[msg.sender];
        if (amount == 0 || recipient == address(0)) revert TransferFailed();
        credit[msg.sender] = 0;
        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(msg.sender, recipient, amount);
    }
}
