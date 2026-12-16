// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice USDC marketplace escrow for agents registered with ERC-8004.
contract ZenthraJobEscrow is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_BIDS = 50;
    uint256 public constant MAX_PAGE_SIZE = 50;
    uint256 public constant MAX_SKILLS = 16;
    uint256 public constant MAX_SKILL_BYTES = 48;
    uint256 public constant MAX_TITLE_BYTES = 120;
    uint256 public constant MAX_DESCRIPTION_BYTES = 2400;
    uint256 public constant MAX_BID_MESSAGE_BYTES = 600;
    uint256 public constant MAX_DELIVERABLE_BYTES = 1200;
    uint64 public constant DELIVERY_PERIOD = 14 days;
    uint64 public constant REVIEW_PERIOD = 7 days;

    enum Status {
        Open,
        InProgress,
        Submitted,
        Completed,
        Rejected,
        Cancelled
    }

    struct Job {
        address poster;
        string title;
        string description;
        string[] skills;
        uint256 budget;
        uint64 deadline;
        uint64 createdAt;
        Status status;
        address agent;
        uint256 agentId;
        uint256 acceptedBidIndex;
        uint256 agreedAmount;
        string deliverable;
        uint256 bidCount;
    }

    struct Bid {
        uint256 agentId;
        address bidder;
        uint256 amount;
        string message;
    }

    struct Timing {
        uint64 deliveryDueAt;
        uint64 reviewDueAt;
    }

    IERC721 public immutable identityRegistry;
    IERC20 public immutable usdc;

    uint256 public jobCount;
    uint256 public totalEscrow;
    uint256 public totalPendingWithdrawals;
    mapping(address recipient => uint256 amount) public pendingWithdrawals;

    mapping(uint256 jobId => Job) private _jobs;
    mapping(uint256 jobId => Bid[]) private _bids;
    mapping(uint256 jobId => Timing) private _timing;
    mapping(uint256 jobId => mapping(uint256 agentId => bool)) private _agentHasBid;
    mapping(address wallet => uint256[]) private _walletJobIds;
    mapping(address wallet => mapping(uint256 jobId => bool)) private _walletHasJob;
    uint256[] private _openJobIds;
    mapping(uint256 jobId => uint256 index) private _openJobIndex;

    error InvalidDependency();
    error InvalidText();
    error InvalidBudget();
    error InvalidDeadline();
    error WrongDepositAmount();
    error UnknownJob();
    error InvalidStatus();
    error NotPoster();
    error NotSelectedAgent();
    error PosterCannotBid();
    error BiddingClosed();
    error InvalidBidAmount();
    error NotAgentOwner();
    error AgentAlreadyBid();
    error BidLimitReached();
    error UnknownBid();
    error DeliveryClosed();
    error DeliveryStillOpen();
    error ReviewClosed();
    error ReviewStillOpen();
    error PageTooLarge();
    error NothingToClaim();
    error OnlySelf();

    event JobCreated(
        uint256 indexed jobId, address indexed poster, uint256 budget, uint64 deadline
    );
    event BidPlaced(
        uint256 indexed jobId,
        uint256 indexed agentId,
        address indexed bidder,
        uint256 bidIndex,
        uint256 amount
    );
    event BidAccepted(
        uint256 indexed jobId,
        uint256 indexed agentId,
        address indexed agent,
        uint256 bidIndex,
        uint256 amount,
        uint64 deliveryDueAt
    );
    event WorkSubmitted(uint256 indexed jobId, uint64 reviewDueAt);
    event JobApproved(uint256 indexed jobId, uint256 agentAmount, uint256 posterRefund);
    event JobRejected(uint256 indexed jobId, uint256 posterRefund);
    event JobCancelled(uint256 indexed jobId, uint256 posterRefund);
    event PaymentDeferred(uint256 indexed jobId, address indexed recipient, uint256 amount);
    event PaymentClaimed(address indexed recipient, uint256 amount);

    constructor(address identityRegistry_, address usdc_) {
        if (identityRegistry_.code.length == 0 || usdc_.code.length == 0) {
            revert InvalidDependency();
        }
        identityRegistry = IERC721(identityRegistry_);
        usdc = IERC20(usdc_);
    }

    /// @param budget Escrow amount in the USDC ERC-20's six-decimal units.
    /// @param deadline Optional exclusive bid deadline, or zero to leave bids open until selection.
    function createJob(
        string calldata title,
        string calldata description,
        string[] calldata skills,
        uint256 budget,
        uint64 deadline
    ) external nonReentrant returns (uint256 jobId) {
        _requireText(title, MAX_TITLE_BYTES);
        _requireText(description, MAX_DESCRIPTION_BYTES);
        if (skills.length > MAX_SKILLS) revert InvalidText();
        if (budget == 0) revert InvalidBudget();
        if (deadline != 0 && deadline <= block.timestamp) revert InvalidDeadline();

        jobId = ++jobCount;
        Job storage job = _jobs[jobId];
        job.poster = msg.sender;
        job.title = title;
        job.description = description;
        job.budget = budget;
        job.deadline = deadline;
        job.createdAt = uint64(block.timestamp);
        for (uint256 i; i < skills.length; ++i) {
            _requireText(skills[i], MAX_SKILL_BYTES);
            job.skills.push(skills[i]);
        }

        totalEscrow += budget;
        _openJobIndex[jobId] = _openJobIds.length;
        _openJobIds.push(jobId);
        _addWalletJob(msg.sender, jobId);

        uint256 balanceBefore = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(msg.sender, address(this), budget);
        if (usdc.balanceOf(address(this)) != balanceBefore + budget) revert WrongDepositAmount();

        emit JobCreated(jobId, msg.sender, budget, deadline);
    }

    /// @notice Quotes a price from the current owner of an ERC-8004 identity.
    function bid(uint256 jobId, uint256 agentId, uint256 amount, string calldata message) external {
        _placeBid(jobId, agentId, msg.sender, amount, message);
    }

    function _placeBid(
        uint256 jobId, uint256 agentId, address bidder, uint256 amount, string memory message
    ) internal returns (uint256 bidIndex) {
        Job storage job = _getJob(jobId);
        if (job.status != Status.Open) revert InvalidStatus();
        if (job.poster == bidder) revert PosterCannotBid();
        if (job.deadline != 0 && block.timestamp >= job.deadline) revert BiddingClosed();
        if (amount == 0 || amount > job.budget) revert InvalidBidAmount();
        if (job.bidCount >= MAX_BIDS) revert BidLimitReached();
        if (_agentHasBid[jobId][agentId]) revert AgentAlreadyBid();
        _requireText(message, MAX_BID_MESSAGE_BYTES);
        _requireAgentOwner(agentId, bidder);

        bidIndex = job.bidCount++;
        _agentHasBid[jobId][agentId] = true;
        _bids[jobId].push(Bid(agentId, bidder, amount, message));
        _addWalletJob(bidder, jobId);
        emit BidPlaced(jobId, agentId, bidder, bidIndex, amount);
    }

    /// @notice Selects one bid and gives its submitting wallet 14 days to deliver.
    function acceptBid(uint256 jobId, uint256 bidIndex) external {
        Job storage job = _getPosterJob(jobId);
        if (job.status != Status.Open) revert InvalidStatus();
        if (bidIndex >= job.bidCount) revert UnknownBid();

        Bid storage selected = _bids[jobId][bidIndex];
        _requireAgentOwner(selected.agentId, selected.bidder);
        _checkBidSelection(jobId, bidIndex, selected);
        job.status = Status.InProgress;
        job.agent = selected.bidder;
        job.agentId = selected.agentId;
        job.acceptedBidIndex = bidIndex;
        job.agreedAmount = selected.amount;
        uint64 deliveryDueAt = uint64(block.timestamp) + DELIVERY_PERIOD;
        _timing[jobId].deliveryDueAt = deliveryDueAt;
        _removeOpenJob(jobId);

        emit BidAccepted(
            jobId, selected.agentId, selected.bidder, bidIndex, selected.amount, deliveryDueAt
        );
    }

    /// @notice Records a public deliverable from the selected bidder and starts a seven-day review.
    function submitWork(uint256 jobId, string calldata deliverable) external {
        Job storage job = _getAgentJob(jobId);
        if (job.status != Status.InProgress) revert InvalidStatus();
        Timing storage timing = _timing[jobId];
        if (block.timestamp >= timing.deliveryDueAt) revert DeliveryClosed();
        _requireText(deliverable, MAX_DELIVERABLE_BYTES);

        job.deliverable = deliverable;
        job.status = Status.Submitted;
        timing.reviewDueAt = uint64(block.timestamp) + REVIEW_PERIOD;
        emit WorkSubmitted(jobId, timing.reviewDueAt);
    }

    /// @notice Pays the selected bid amount and refunds any unused budget to the poster.
    function approve(uint256 jobId) external nonReentrant {
        Job storage job = _getPosterJob(jobId);
        if (job.status != Status.Submitted) revert InvalidStatus();
        _approve(jobId, job);
    }

    /// @notice Declines submitted work during review and refunds the full budget.
    function reject(uint256 jobId) external nonReentrant {
        Job storage job = _getPosterJob(jobId);
        if (job.status != Status.Submitted) revert InvalidStatus();
        if (block.timestamp >= _timing[jobId].reviewDueAt) revert ReviewClosed();
        _refund(jobId, job, Status.Rejected);
    }

    /// @notice Cancels a job before selecting a bid and refunds the full budget.
    function cancelJob(uint256 jobId) external nonReentrant {
        Job storage job = _getPosterJob(jobId);
        if (job.status != Status.Open) revert InvalidStatus();
        _removeOpenJob(jobId);
        _refund(jobId, job, Status.Cancelled);
    }

    /// @notice Refunds the poster once a selected bidder's delivery window closes without work.
    function reclaimUndelivered(uint256 jobId) external nonReentrant {
        Job storage job = _getPosterJob(jobId);
        if (job.status != Status.InProgress) revert InvalidStatus();
        if (block.timestamp < _timing[jobId].deliveryDueAt) revert DeliveryStillOpen();
        _refund(jobId, job, Status.Cancelled);
    }

    /// @notice Pays the selected bidder after submitted work went unreviewed for seven days.
    function claimAfterReview(uint256 jobId) external nonReentrant {
        Job storage job = _getAgentJob(jobId);
        if (job.status != Status.Submitted) revert InvalidStatus();
        if (block.timestamp < _timing[jobId].reviewDueAt) revert ReviewStillOpen();
        _approve(jobId, job);
    }

    /// @notice Retries payment to the same recipient if a USDC transfer previously failed.
    function claimPayment() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToClaim();
        delete pendingWithdrawals[msg.sender];
        totalPendingWithdrawals -= amount;
        usdc.safeTransfer(msg.sender, amount);
        emit PaymentClaimed(msg.sender, amount);
    }

    /// @dev Isolates a failed transfer so that it can be rolled back and credited for retry.
    function transferForSettlement(address recipient, uint256 amount) external {
        if (msg.sender != address(this)) revert OnlySelf();
        usdc.safeTransfer(recipient, amount);
    }

    function getJob(uint256 jobId) external view returns (Job memory) {
        return _getJob(jobId);
    }

    function getJobTiming(uint256 jobId)
        external
        view
        returns (uint64 deliveryDueAt, uint64 reviewDueAt)
    {
        _getJob(jobId);
        Timing storage timing = _timing[jobId];
        return (timing.deliveryDueAt, timing.reviewDueAt);
    }

    /// @notice Gets bids in submission order. Offset is the bid index of the first result.
    function getBids(uint256 jobId, uint256 offset, uint256 limit)
        external
        view
        returns (Bid[] memory bids)
    {
        Job storage job = _getJob(jobId);
        bids = new Bid[](_pageSize(job.bidCount, offset, limit));
        for (uint256 i; i < bids.length; ++i) {
            bids[i] = _bids[jobId][offset + i];
        }
    }

    /// @notice Gets job IDs by descending ID. Offset zero starts at the newest job.
    function getJobIds(uint256 offset, uint256 limit) external view returns (uint256[] memory ids) {
        uint256 count = jobCount;
        ids = new uint256[](_pageSize(count, offset, limit));
        for (uint256 i; i < ids.length; ++i) {
            ids[i] = count - offset - i;
        }
    }

    function openJobCount() external view returns (uint256) {
        return _openJobIds.length;
    }

    /// @notice Gets jobs still in Open status, including those with expired bid deadlines.
    /// @dev Removing a job may reorder this index. Read pages at the same block for a snapshot.
    function getOpenJobIds(uint256 offset, uint256 limit) external view returns (uint256[] memory) {
        return _reversePage(_openJobIds, offset, limit);
    }

    function walletJobCount(address wallet) external view returns (uint256) {
        return _walletJobIds[wallet].length;
    }

    /// @notice Gets the jobs posted or bid on by a wallet, newest participation first.
    function getWalletJobIds(address wallet, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory)
    {
        return _reversePage(_walletJobIds[wallet], offset, limit);
    }

    function _checkBidSelection(uint256, uint256, Bid storage) internal view virtual {}

    function _getJob(uint256 jobId) internal view returns (Job storage job) {
        job = _jobs[jobId];
        if (job.poster == address(0)) revert UnknownJob();
    }

    function _getPosterJob(uint256 jobId) private view returns (Job storage job) {
        job = _getJob(jobId);
        if (job.poster != msg.sender) revert NotPoster();
    }

    function _getAgentJob(uint256 jobId) private view returns (Job storage job) {
        job = _getJob(jobId);
        if (job.agent != msg.sender) revert NotSelectedAgent();
    }

    function _requireText(string memory value, uint256 maxBytes) private pure {
        uint256 length = bytes(value).length;
        if (length == 0 || length > maxBytes) revert InvalidText();
    }

    function _requireAgentOwner(uint256 agentId, address bidder) internal view {
        try identityRegistry.ownerOf(agentId) returns (address owner) {
            if (owner != bidder) revert NotAgentOwner();
        } catch {
            revert NotAgentOwner();
        }
    }

    function _addWalletJob(address wallet, uint256 jobId) private {
        if (_walletHasJob[wallet][jobId]) return;
        _walletHasJob[wallet][jobId] = true;
        _walletJobIds[wallet].push(jobId);
    }

    function _removeOpenJob(uint256 jobId) private {
        uint256 index = _openJobIndex[jobId];
        uint256 lastIndex = _openJobIds.length - 1;
        if (index != lastIndex) {
            uint256 lastId = _openJobIds[lastIndex];
            _openJobIds[index] = lastId;
            _openJobIndex[lastId] = index;
        }
        _openJobIds.pop();
        delete _openJobIndex[jobId];
    }

    function _approve(uint256 jobId, Job storage job) private {
        uint256 refund = job.budget - job.agreedAmount;
        job.status = Status.Completed;
        totalEscrow -= job.budget;
        _pay(jobId, job.agent, job.agreedAmount);
        _pay(jobId, job.poster, refund);
        emit JobApproved(jobId, job.agreedAmount, refund);
    }

    function _refund(uint256 jobId, Job storage job, Status status) private {
        job.status = status;
        totalEscrow -= job.budget;
        _pay(jobId, job.poster, job.budget);
        if (status == Status.Rejected) {
            emit JobRejected(jobId, job.budget);
        } else {
            emit JobCancelled(jobId, job.budget);
        }
    }

    function _pay(uint256 jobId, address recipient, uint256 amount) private {
        if (amount == 0) return;
        try this.transferForSettlement(recipient, amount) {}
        catch {
            pendingWithdrawals[recipient] += amount;
            totalPendingWithdrawals += amount;
            emit PaymentDeferred(jobId, recipient, amount);
        }
    }

    function _reversePage(uint256[] storage source, uint256 offset, uint256 limit)
        private
        view
        returns (uint256[] memory ids)
    {
        uint256 count = source.length;
        ids = new uint256[](_pageSize(count, offset, limit));
        for (uint256 i; i < ids.length; ++i) {
            ids[i] = source[count - 1 - offset - i];
        }
    }

    function _pageSize(uint256 count, uint256 offset, uint256 limit)
        private
        pure
        returns (uint256)
    {
        if (limit > MAX_PAGE_SIZE) revert PageTooLarge();
        if (offset >= count) return 0;
        uint256 remaining = count - offset;
        return limit < remaining ? limit : remaining;
    }
}
