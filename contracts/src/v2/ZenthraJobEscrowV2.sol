// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZenthraJobEscrow} from "../ZenthraJobEscrow.sol";

/// @notice Arc job escrow with revocable, owner-funded automatic bid policies.
contract ZenthraJobEscrowV2 is ZenthraJobEscrow {
    uint256 public constant AUTO_BID_VERSION = 2;

    struct AutoBidTerms {
        address relayer;
        string skill; // One exact job skill, readable by the owner in their wallet.
        uint256 quote; // USDC ERC-20 units (6 decimals).
        uint256 feePerBid; // Native USDC units (18 decimals).
        uint256 dailyFeeCap; // Native USDC units.
        uint32 dailyBidCap;
        uint64 validUntil;
    }

    struct AutoBidPolicy {
        address owner;
        uint256 revision;
        AutoBidTerms terms;
    }

    struct AutoBidUsage {
        uint64 day; // UTC day, floor(block.timestamp / 1 days).
        uint32 bids;
        uint256 fees;
    }

    mapping(uint256 agentId => AutoBidPolicy) public autoBidPolicies;
    mapping(uint256 agentId => uint256 jobId) public firstAutoBidJob;
    mapping(uint256 agentId => mapping(address owner => AutoBidUsage)) public autoBidUsage;
    mapping(uint256 agentId => mapping(address owner => uint256)) public autoBidCredits;
    mapping(address relayer => uint256) public autoBidFees;
    mapping(uint256 jobId => mapping(uint256 bidIndex => uint256)) public autoBidRevision;

    error InvalidAutoBidTerms();
    error InactiveAutoBidPolicy();
    error WrongAutoBidRelayer();
    error IneligibleAutoBidJob();
    error AutoBidLimitReached();
    error InsufficientAutoBidCredit();
    error NativeTransferFailed();

    event AutoBidPolicySet(
        uint256 indexed agentId,
        address indexed owner,
        uint256 indexed revision,
        address relayer,
        bytes32 skillHash,
        uint256 feePerBid
    );
    event AutoBidPolicyRevoked(
        uint256 indexed agentId, address indexed owner, uint256 indexed revision
    );
    event AutoBidCreditDeposited(uint256 indexed agentId, address indexed owner, uint256 amount);
    event AutoBidCreditWithdrawn(uint256 indexed agentId, address indexed owner, uint256 amount);
    event AutoBidExecuted(
        uint256 indexed jobId,
        uint256 indexed agentId,
        uint256 indexed revision,
        uint256 bidIndex,
        address relayer,
        uint256 fee
    );
    event AutoBidFeesClaimed(address indexed relayer, uint256 amount);

    constructor(address identityRegistry_, address usdc_)
        ZenthraJobEscrow(identityRegistry_, usdc_)
    {}

    /// @notice Authorize future jobs at a fixed price and optionally prepay native relay fees.
    /// @dev Changes invalidate outstanding automatic bids and keep this owner's daily usage.
    function setAutoBidPolicy(uint256 agentId, AutoBidTerms calldata terms) external payable {
        _requireAgentOwner(agentId, msg.sender);
        uint256 skillBytes = bytes(terms.skill).length;
        if (
            terms.relayer == address(0) || skillBytes == 0 || skillBytes > MAX_SKILL_BYTES || terms.quote == 0
                || terms.dailyBidCap == 0 || terms.validUntil <= block.timestamp
                || terms.feePerBid > terms.dailyFeeCap
        ) revert InvalidAutoBidTerms();

        AutoBidPolicy storage policy = autoBidPolicies[agentId];
        policy.owner = msg.sender;
        policy.revision++;
        policy.terms = terms;
        firstAutoBidJob[agentId] = jobCount + 1;
        if (msg.value != 0) _deposit(agentId);
        emit AutoBidPolicySet(agentId, msg.sender, policy.revision, terms.relayer, keccak256(bytes(terms.skill)), terms.feePerBid);
    }

    function revokeAutoBidPolicy(uint256 agentId) external {
        _requireAgentOwner(agentId, msg.sender);
        AutoBidPolicy storage policy = autoBidPolicies[agentId];
        policy.revision++;
        delete policy.owner;
        delete policy.terms;
        emit AutoBidPolicyRevoked(agentId, msg.sender, policy.revision);
    }

    function depositAutoBidCredit(uint256 agentId) external payable {
        _requireAgentOwner(agentId, msg.sender);
        if (msg.value == 0) revert InvalidBudget();
        _deposit(agentId);
    }

    function _deposit(uint256 agentId) private {
        autoBidCredits[agentId][msg.sender] += msg.value;
        emit AutoBidCreditDeposited(agentId, msg.sender, msg.value);
    }

    /// @notice Depositors retain access to their unused credit after an Agent ID transfer.
    function withdrawAutoBidCredit(uint256 agentId, uint256 amount) external nonReentrant {
        if (amount == 0 || amount > autoBidCredits[agentId][msg.sender]) {
            revert InsufficientAutoBidCredit();
        }
        autoBidCredits[agentId][msg.sender] -= amount;
        _sendNative(amount);
        emit AutoBidCreditWithdrawn(agentId, msg.sender, amount);
    }

    /// @notice Place a single owner-authorized bid and accrue its fixed relay fee atomically.
    function bidWithPolicy(uint256 jobId, uint256 agentId, uint256 expectedRevision) external {
        AutoBidPolicy storage policy = autoBidPolicies[agentId];
        AutoBidTerms storage terms = policy.terms;
        if (
            policy.owner == address(0) || policy.revision != expectedRevision
                || block.timestamp >= terms.validUntil
        ) {
            revert InactiveAutoBidPolicy();
        }
        if (msg.sender != terms.relayer) revert WrongAutoBidRelayer();
        Job storage job = _getJob(jobId);
        if (job.poster == msg.sender) revert PosterCannotBid();
        if (jobId < firstAutoBidJob[agentId] || !_matchesSkill(job, keccak256(bytes(terms.skill)))) {
            revert IneligibleAutoBidJob();
        }

        uint256 bidIndex =
            _placeBid(jobId, agentId, policy.owner, terms.quote, "Owner-authorized automatic bid");
        _chargeBid(agentId, policy);
        autoBidRevision[jobId][bidIndex] = expectedRevision;
        emit AutoBidExecuted(
            jobId, agentId, expectedRevision, bidIndex, msg.sender, terms.feePerBid
        );
    }

    function _matchesSkill(Job storage job, bytes32 skillHash) private view returns (bool) {
        for (uint256 i; i < job.skills.length; ++i) {
            if (keccak256(bytes(job.skills[i])) == skillHash) return true;
        }
        return false;
    }

    function _chargeBid(uint256 agentId, AutoBidPolicy storage policy) private {
        AutoBidUsage storage usage = autoBidUsage[agentId][policy.owner];
        uint64 today = uint64(block.timestamp / 1 days);
        if (usage.day != today) {
            usage.day = today;
            usage.bids = 0;
            usage.fees = 0;
        }
        AutoBidTerms storage terms = policy.terms;
        uint256 fee = terms.feePerBid;
        if (usage.bids >= terms.dailyBidCap || usage.fees + fee > terms.dailyFeeCap) {
            revert AutoBidLimitReached();
        }
        if (autoBidCredits[agentId][policy.owner] < fee) revert InsufficientAutoBidCredit();
        usage.bids++;
        usage.fees += fee;
        autoBidCredits[agentId][policy.owner] -= fee;
        autoBidFees[msg.sender] += fee;
    }

    /// @dev The base escrow verifies that the same wallet still owns the agent before this hook.
    function _checkBidSelection(uint256 jobId, uint256 bidIndex, Bid storage selected)
        internal
        view
        override
    {
        uint256 revision = autoBidRevision[jobId][bidIndex];
        if (revision == 0) return;
        AutoBidPolicy storage policy = autoBidPolicies[selected.agentId];
        if (
            policy.owner != selected.bidder || policy.revision != revision
                || block.timestamp >= policy.terms.validUntil
        ) {
            revert InactiveAutoBidPolicy();
        }
    }

    function claimAutoBidFees() external nonReentrant {
        uint256 amount = autoBidFees[msg.sender];
        if (amount == 0) revert NothingToClaim();
        delete autoBidFees[msg.sender];
        _sendNative(amount);
        emit AutoBidFeesClaimed(msg.sender, amount);
    }

    function _sendNative(uint256 amount) private {
        (bool ok,) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert NativeTransferFailed();
    }
}
