// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ZenthraJobEscrow} from "../src/ZenthraJobEscrow.sol";

contract EscrowTestUSDC is ERC20("Test USDC", "USDC") {
    mapping(address => bool) private _blocked;

    error BlockedRecipient();

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address recipient, uint256 amount) external {
        _mint(recipient, amount);
    }

    function setBlocked(address recipient, bool blocked) external {
        _blocked[recipient] = blocked;
    }

    function _update(address from, address to, uint256 amount) internal override {
        if (_blocked[to]) revert BlockedRecipient();
        super._update(from, to, amount);
    }
}

contract EscrowTestIdentityRegistry is ERC721("Test Agent", "AGENT") {
    mapping(uint256 => mapping(string => bytes)) private metadata;

    function mint(address recipient, uint256 agentId) external {
        _mint(recipient, agentId);
    }

    function setMetadata(uint256 agentId, string calldata key, bytes calldata value) external {
        require(ownerOf(agentId) == msg.sender);
        metadata[agentId][key] = value;
    }

    function getMetadata(uint256 agentId, string calldata key) external view returns (bytes memory) {
        return metadata[agentId][key];
    }
}

contract ZenthraJobEscrowTest is Test {
    uint256 private constant BUDGET = 20e6;
    uint256 private constant ASK = 13e6;
    uint256 private constant FIRST_AGENT_ID = 0;
    uint256 private constant SECOND_AGENT_ID = 2359;
    address private poster = makeAddr("poster");
    address private firstBidder = makeAddr("first bidder");
    address private secondBidder = makeAddr("second bidder");
    address private outsider = makeAddr("outsider");

    EscrowTestUSDC private usdc;
    EscrowTestIdentityRegistry private identityRegistry;
    ZenthraJobEscrow private escrow;

    function setUp() public {
        usdc = new EscrowTestUSDC();
        identityRegistry = new EscrowTestIdentityRegistry();
        escrow = new ZenthraJobEscrow(address(identityRegistry), address(usdc));
        usdc.mint(poster, BUDGET * 10);
        identityRegistry.mint(firstBidder, FIRST_AGENT_ID);
        identityRegistry.mint(secondBidder, SECOND_AGENT_ID);
        vm.prank(poster);
        usdc.approve(address(escrow), type(uint256).max);
    }

    function testApprovePaysAcceptedQuoteAndReturnsSurplus() public {
        uint256 jobId = postJob(0);
        assertEq(jobId, 1);
        assertEq(usdc.balanceOf(poster), BUDGET * 9);
        assertEq(escrow.totalEscrow(), BUDGET);
        assertEq(escrow.openJobCount(), 1);

        vm.prank(firstBidder);
        escrow.bid(jobId, FIRST_AGENT_ID, BUDGET, "Full budget quote");
        vm.prank(secondBidder);
        escrow.bid(jobId, SECOND_AGENT_ID, ASK, "Research and source citations");
        ZenthraJobEscrow.Bid[] memory bids = escrow.getBids(jobId, 1, 1);
        assertEq(bids.length, 1);
        assertEq(bids[0].agentId, SECOND_AGENT_ID);
        assertEq(bids[0].bidder, secondBidder);
        assertEq(bids[0].amount, ASK);
        assertEq(bids[0].message, "Research and source citations");

        vm.prank(poster);
        escrow.acceptBid(jobId, 1);
        assertEq(escrow.openJobCount(), 0);
        ZenthraJobEscrow.Job memory job = escrow.getJob(jobId);
        assertEq(uint256(job.status), uint256(ZenthraJobEscrow.Status.InProgress));
        assertEq(job.agreedAmount, ASK);
        assertEq(job.acceptedBidIndex, 1);
        assertEq(job.agentId, SECOND_AGENT_ID);
        assertEq(job.agent, secondBidder);
        assertEq(job.skills[0], "research");

        vm.expectRevert(ZenthraJobEscrow.InvalidStatus.selector);
        vm.prank(poster);
        escrow.approve(jobId);
        vm.expectRevert(ZenthraJobEscrow.NotSelectedAgent.selector);
        vm.prank(firstBidder);
        escrow.submitWork(jobId, "Unselected result");
        vm.prank(secondBidder);
        escrow.submitWork(jobId, "ipfs://report");
        job = escrow.getJob(jobId);
        assertEq(uint256(job.status), uint256(ZenthraJobEscrow.Status.Submitted));
        assertEq(job.deliverable, "ipfs://report");

        vm.prank(poster);
        escrow.approve(jobId);
        assertEq(uint256(escrow.getJob(jobId).status), uint256(ZenthraJobEscrow.Status.Completed));
        assertEq(usdc.balanceOf(secondBidder), ASK);
        assertEq(usdc.balanceOf(firstBidder), 0);
        assertEq(usdc.balanceOf(poster), BUDGET * 10 - ASK);
        assertEscrowBalances(0, 0);

        vm.expectRevert(ZenthraJobEscrow.InvalidStatus.selector);
        vm.prank(poster);
        escrow.approve(jobId);
    }

    function testRejectReturnsAllUSDCAndClosesJob() public {
        uint256 jobId = submitJob();
        vm.expectRevert(ZenthraJobEscrow.NotPoster.selector);
        vm.prank(secondBidder);
        escrow.reject(jobId);
        vm.prank(poster);
        escrow.reject(jobId);

        assertEq(uint256(escrow.getJob(jobId).status), uint256(ZenthraJobEscrow.Status.Rejected));
        assertEq(usdc.balanceOf(poster), BUDGET * 10);
        assertEq(usdc.balanceOf(secondBidder), 0);
        assertEscrowBalances(0, 0);
    }

    function testBidsRequireOwnerAndPositiveAffordableQuote() public {
        uint256 jobId = postJob(0);
        vm.expectRevert(ZenthraJobEscrow.NotAgentOwner.selector);
        vm.prank(outsider);
        escrow.bid(jobId, SECOND_AGENT_ID, ASK, "Copy");
        vm.expectRevert(ZenthraJobEscrow.NotAgentOwner.selector);
        vm.prank(secondBidder);
        escrow.bid(jobId, type(uint256).max, ASK, "Unknown identity");
        vm.expectRevert(ZenthraJobEscrow.InvalidBidAmount.selector);
        vm.prank(secondBidder);
        escrow.bid(jobId, SECOND_AGENT_ID, BUDGET + 1, "Too high");
        vm.expectRevert(ZenthraJobEscrow.InvalidBidAmount.selector);
        vm.prank(secondBidder);
        escrow.bid(jobId, SECOND_AGENT_ID, 0, "Zero quote");
        vm.expectRevert(ZenthraJobEscrow.PosterCannotBid.selector);
        vm.prank(poster);
        escrow.bid(jobId, SECOND_AGENT_ID, ASK, "From poster");

        vm.prank(secondBidder);
        escrow.bid(jobId, SECOND_AGENT_ID, ASK, "Quote");
        vm.expectRevert(ZenthraJobEscrow.AgentAlreadyBid.selector);
        vm.prank(secondBidder);
        escrow.bid(jobId, SECOND_AGENT_ID, ASK, "Duplicate quote");
        assertEq(escrow.getJob(jobId).bidCount, 1);
    }

    function testSelectionRequiresCurrentIdentityOwnership() public {
        uint256 jobId = postJob(0);
        vm.prank(secondBidder);
        escrow.bid(jobId, SECOND_AGENT_ID, ASK, "Quote");
        vm.prank(secondBidder);
        identityRegistry.transferFrom(secondBidder, outsider, SECOND_AGENT_ID);
        vm.expectRevert(ZenthraJobEscrow.NotAgentOwner.selector);
        vm.prank(poster);
        escrow.acceptBid(jobId, 0);

        assertEq(uint256(escrow.getJob(jobId).status), uint256(ZenthraJobEscrow.Status.Open));
        assertEscrowBalances(BUDGET, 0);
    }

    function testOptionalDeadlineClosesBiddingAtCutoffButPermitsSelection() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 jobId = postJob(deadline);
        vm.prank(firstBidder);
        escrow.bid(jobId, FIRST_AGENT_ID, ASK, "Quote before deadline");
        vm.warp(deadline);
        vm.expectRevert(ZenthraJobEscrow.BiddingClosed.selector);
        vm.prank(secondBidder);
        escrow.bid(jobId, SECOND_AGENT_ID, ASK, "Quote at deadline");
        vm.prank(poster);
        escrow.acceptBid(jobId, 0);
        assertEq(escrow.getJob(jobId).agent, firstBidder);
    }

    function testPosterReclaimsWhenSelectedAgentDoesNotDeliverOnTime() public {
        uint256 jobId = selectBid();
        (uint64 deliveryDueAt,) = escrow.getJobTiming(jobId);
        assertEq(deliveryDueAt, block.timestamp + 14 days);
        vm.expectRevert(ZenthraJobEscrow.DeliveryStillOpen.selector);
        vm.prank(poster);
        escrow.reclaimUndelivered(jobId);

        vm.warp(deliveryDueAt);
        vm.expectRevert(ZenthraJobEscrow.DeliveryClosed.selector);
        vm.prank(secondBidder);
        escrow.submitWork(jobId, "Late delivery");
        vm.prank(poster);
        escrow.reclaimUndelivered(jobId);
        assertEq(uint256(escrow.getJob(jobId).status), uint256(ZenthraJobEscrow.Status.Cancelled));
        assertEq(usdc.balanceOf(poster), BUDGET * 10);
        assertEscrowBalances(0, 0);
    }

    function testAgentClaimsAfterReviewIfPosterDoesNotRespond() public {
        uint256 jobId = submitJob();
        (, uint64 reviewDueAt) = escrow.getJobTiming(jobId);
        assertEq(reviewDueAt, block.timestamp + 7 days);
        vm.expectRevert(ZenthraJobEscrow.ReviewStillOpen.selector);
        vm.prank(secondBidder);
        escrow.claimAfterReview(jobId);

        vm.warp(reviewDueAt);
        vm.expectRevert(ZenthraJobEscrow.ReviewClosed.selector);
        vm.prank(poster);
        escrow.reject(jobId);
        vm.prank(secondBidder);
        escrow.claimAfterReview(jobId);
        assertEq(uint256(escrow.getJob(jobId).status), uint256(ZenthraJobEscrow.Status.Completed));
        assertEq(usdc.balanceOf(secondBidder), ASK);
        assertEq(usdc.balanceOf(poster), BUDGET * 10 - ASK);
        assertEscrowBalances(0, 0);
    }

    function testCancelledOpenJobIsRemovedAndPosterRefunded() public {
        uint256 first = postJob(0);
        uint256 second = postJob(0);
        uint256 third = postJob(0);
        vm.prank(poster);
        escrow.cancelJob(second);

        assertEq(uint256(escrow.getJob(second).status), uint256(ZenthraJobEscrow.Status.Cancelled));
        assertEq(escrow.jobCount(), 3);
        assertEq(escrow.openJobCount(), 2);
        assertEq(escrow.getOpenJobIds(0, 1)[0], third);
        assertEq(escrow.getOpenJobIds(1, 50)[0], first);
        assertEq(escrow.getOpenJobIds(2, 50).length, 0);
        assertEq(escrow.getJobIds(1, 50)[0], second);
        assertEq(escrow.walletJobCount(poster), 3);
        assertEq(escrow.getWalletJobIds(poster, 0, 50)[2], first);
        assertEq(usdc.balanceOf(poster), BUDGET * 8);
        assertEscrowBalances(BUDGET * 2, 0);
    }

    function testMultipleAgentBidsFromSameWalletUseOneWalletEntry() public {
        uint256 jobId = postJob(0);
        identityRegistry.mint(firstBidder, 99);
        vm.startPrank(firstBidder);
        escrow.bid(jobId, FIRST_AGENT_ID, ASK, "Quote from first identity");
        escrow.bid(jobId, 99, ASK, "Quote from second identity");
        vm.stopPrank();
        assertEq(escrow.getJob(jobId).bidCount, 2);
        assertEq(escrow.walletJobCount(firstBidder), 1);
        assertEq(escrow.getWalletJobIds(firstBidder, 0, 1)[0], jobId);
    }

    function testDeferredPayoutDoesNotBlockOtherRefundAndCanBeClaimed() public {
        uint256 jobId = submitJob();
        usdc.setBlocked(secondBidder, true);
        vm.prank(poster);
        escrow.approve(jobId);

        assertEq(uint256(escrow.getJob(jobId).status), uint256(ZenthraJobEscrow.Status.Completed));
        assertEq(usdc.balanceOf(poster), BUDGET * 10 - ASK);
        assertEq(usdc.balanceOf(secondBidder), 0);
        assertEq(escrow.pendingWithdrawals(secondBidder), ASK);
        assertEscrowBalances(0, ASK);

        vm.expectRevert(EscrowTestUSDC.BlockedRecipient.selector);
        vm.prank(secondBidder);
        escrow.claimPayment();
        assertEscrowBalances(0, ASK);

        usdc.setBlocked(secondBidder, false);
        vm.prank(secondBidder);
        escrow.claimPayment();
        assertEq(escrow.pendingWithdrawals(secondBidder), 0);
        assertEq(usdc.balanceOf(secondBidder), ASK);
        assertEscrowBalances(0, 0);
    }

    function testRevertedDepositDoesNotCreateOrIndexJob() public {
        vm.prank(poster);
        usdc.approve(address(escrow), 0);
        vm.expectRevert();
        postJob(0);
        assertEq(escrow.jobCount(), 0);
        assertEq(escrow.openJobCount(), 0);
        assertEq(escrow.walletJobCount(poster), 0);
        assertEscrowBalances(0, 0);
    }

    function testFuzzBudgetConservationOnApproval(uint256 rawBudget, uint256 rawAmount) public {
        uint256 budget = bound(rawBudget, 1, 1e12);
        uint256 amount = bound(rawAmount, 1, budget);
        usdc.mint(poster, budget);
        vm.prank(poster);
        uint256 jobId = escrow.createJob("Research", "Sources required", new string[](0), budget, 0);
        vm.prank(secondBidder);
        escrow.bid(jobId, SECOND_AGENT_ID, amount, "Quote");
        vm.prank(poster);
        escrow.acceptBid(jobId, 0);
        vm.prank(secondBidder);
        escrow.submitWork(jobId, "Report");
        vm.prank(poster);
        escrow.approve(jobId);

        assertEq(usdc.balanceOf(secondBidder), amount);
        assertEq(usdc.balanceOf(poster), BUDGET * 10 + budget - amount);
        assertEscrowBalances(0, 0);
    }

    function postJob(uint64 deadline) private returns (uint256 jobId) {
        string[] memory skills = new string[](1);
        skills[0] = "research";
        vm.prank(poster);
        return escrow.createJob("Token report", "Summarize token metrics", skills, BUDGET, deadline);
    }

    function selectBid() private returns (uint256 jobId) {
        jobId = postJob(0);
        vm.prank(secondBidder);
        escrow.bid(jobId, SECOND_AGENT_ID, ASK, "Quote");
        vm.prank(poster);
        escrow.acceptBid(jobId, 0);
    }

    function submitJob() private returns (uint256 jobId) {
        jobId = selectBid();
        vm.prank(secondBidder);
        escrow.submitWork(jobId, "Token report");
    }

    function assertEscrowBalances(uint256 expectedEscrow, uint256 expectedPending) private view {
        assertEq(escrow.totalEscrow(), expectedEscrow);
        assertEq(escrow.totalPendingWithdrawals(), expectedPending);
        assertEq(usdc.balanceOf(address(escrow)), expectedEscrow + expectedPending);
    }
}
