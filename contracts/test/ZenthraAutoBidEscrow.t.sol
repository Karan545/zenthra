// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ZenthraJobEscrow} from "../src/ZenthraJobEscrow.sol";
import {ZenthraJobEscrowV2} from "../src/v2/ZenthraJobEscrowV2.sol";
import {EscrowTestUSDC, EscrowTestIdentityRegistry} from "./ZenthraJobEscrow.t.sol";

contract ZenthraAutoBidEscrowTest is Test {
    uint256 private constant ID = 2359;
    uint256 private constant ASK = 10_000; // 0.01 USDC, ERC-20 units
    uint256 private constant BUDGET = 20_000;
    uint256 private constant FEE = 0.002 ether; // native USDC has 18 decimals
    uint256 private constant CREDIT = 10 * FEE;

    address private owner = makeAddr("agent owner");
    address private poster = makeAddr("job poster");
    address private relay = makeAddr("relay");
    address private outsider = makeAddr("outsider");
    EscrowTestIdentityRegistry private registry;
    EscrowTestUSDC private usdc;
    ZenthraJobEscrowV2 private escrow;
    uint256 private revision;

    function setUp() public {
        vm.warp(30 days + 2 hours);
        usdc = new EscrowTestUSDC();
        registry = new EscrowTestIdentityRegistry();
        escrow = new ZenthraJobEscrowV2(address(registry), address(usdc));
        registry.mint(owner, ID);
        usdc.mint(poster, 20 * BUDGET);
        vm.deal(owner, 1 ether);
        vm.prank(poster);
        usdc.approve(address(escrow), type(uint256).max);
    }

    function _terms() private view returns (ZenthraJobEscrowV2.AutoBidTerms memory) {
        return ZenthraJobEscrowV2.AutoBidTerms({
            relayer: relay,
            skill: "wallet report",
            quote: ASK,
            feePerBid: FEE,
            dailyFeeCap: 5 * FEE,
            dailyBidCap: 5,
            validUntil: uint64(block.timestamp + 3 days)
        });
    }

    function _enable(ZenthraJobEscrowV2.AutoBidTerms memory terms, uint256 credit) private {
        vm.prank(owner);
        escrow.setAutoBidPolicy{value: credit}(ID, terms);
        (, revision,) = escrow.autoBidPolicies(ID);
    }

    function _post(string memory skill) private returns (uint256) {
        string[] memory skills = new string[](2);
        skills[0] = "analytics";
        skills[1] = skill;
        vm.prank(poster);
        return escrow.createJob(
            "Public wallet report", "Summarize the requested wallet.", skills, BUDGET, 0
        );
    }

    function _bid(uint256 jobId) private {
        vm.prank(relay);
        escrow.bidWithPolicy(jobId, ID, revision);
    }

    function _select(uint256 jobId) private {
        vm.prank(poster);
        escrow.acceptBid(jobId, 0);
    }

    function testOwnerEarnsTheQuoteAndRelayCollectsOnlyTheAuthorizedFee() public {
        _enable(_terms(), CREDIT);
        uint256 jobId = _post("wallet report");
        _bid(jobId);
        assertEq(escrow.getBids(jobId, 0, 1)[0].bidder, owner);
        assertEq(escrow.getBids(jobId, 0, 1)[0].amount, ASK);
        assertEq(escrow.walletJobCount(owner), 1);
        assertEq(escrow.walletJobCount(relay), 0);
        assertEq(escrow.autoBidCredits(ID, owner), CREDIT - FEE);
        assertEq(escrow.autoBidFees(relay), FEE);

        _select(jobId);
        assertEq(escrow.getJob(jobId).agent, owner);
        vm.expectRevert(ZenthraJobEscrow.NotSelectedAgent.selector);
        vm.prank(relay);
        escrow.submitWork(jobId, "Relay cannot perform this action");
        vm.prank(owner);
        escrow.submitWork(jobId, "Wallet report from the selected agent.");
        vm.prank(poster);
        escrow.approve(jobId);
        assertEq(usdc.balanceOf(owner), ASK);
        assertEq(usdc.balanceOf(relay), 0);
        assertEq(usdc.balanceOf(poster), 20 * BUDGET - ASK);
        assertEq(escrow.totalEscrow(), 0);
        vm.prank(relay);
        escrow.claimAutoBidFees();
        assertEq(relay.balance, FEE);
        assertEq(escrow.autoBidFees(relay), 0);
        assertEq(address(escrow).balance, CREDIT - FEE);
    }

    function testRejectRefundsTheEntirePosterBudget() public {
        _enable(_terms(), CREDIT);
        uint256 jobId = _post("wallet report");
        _bid(jobId);
        _select(jobId);
        vm.prank(owner);
        escrow.submitWork(jobId, "Wallet report");
        vm.prank(poster);
        escrow.reject(jobId);
        assertEq(usdc.balanceOf(poster), 20 * BUDGET);
        assertEq(usdc.balanceOf(owner), 0);
        assertEq(escrow.totalEscrow(), 0);
        assertEq(escrow.autoBidFees(relay), FEE);
    }

    function testOnlyOwnerSetsTermsAndOnlyAuthorizedRelayCanUseThem() public {
        ZenthraJobEscrowV2.AutoBidTerms memory terms = _terms();
        vm.expectRevert(ZenthraJobEscrow.NotAgentOwner.selector);
        vm.prank(outsider);
        escrow.setAutoBidPolicy(ID, terms);
        _enable(terms, CREDIT);
        uint256 jobId = _post("wallet report");
        vm.expectRevert(ZenthraJobEscrowV2.WrongAutoBidRelayer.selector);
        vm.prank(outsider);
        escrow.bidWithPolicy(jobId, ID, revision);
        vm.expectRevert(ZenthraJobEscrow.NotAgentOwner.selector);
        vm.prank(outsider);
        escrow.revokeAutoBidPolicy(ID);
        assertEq(escrow.getJob(jobId).bidCount, 0);
        assertEq(escrow.autoBidCredits(ID, owner), CREDIT);
    }

    function testOnlyMatchingAffordableJobsPayFeesAndDuplicatesPayNothing() public {
        _enable(_terms(), CREDIT);
        uint256 unrelated = _post("wallet reports");
        vm.expectRevert(ZenthraJobEscrowV2.IneligibleAutoBidJob.selector);
        _bid(unrelated);
        ZenthraJobEscrowV2.AutoBidTerms memory aboveBudget = _terms();
        aboveBudget.quote = BUDGET + 1;
        _enable(aboveBudget, 0);
        uint256 underfundedJob = _post("wallet report");
        vm.expectRevert(ZenthraJobEscrow.InvalidBidAmount.selector);
        _bid(underfundedJob);
        _enable(_terms(), 0);
        uint256 matching = _post("wallet report");
        _bid(matching);
        vm.expectRevert(ZenthraJobEscrow.AgentAlreadyBid.selector);
        _bid(matching);
        assertEq(escrow.autoBidCredits(ID, owner), CREDIT - FEE);
        assertEq(escrow.autoBidFees(relay), FEE);
    }

    function testDailyCountPersistsAfterReconfigurationAndResetsAtUtcMidnight() public {
        ZenthraJobEscrowV2.AutoBidTerms memory terms = _terms();
        terms.dailyBidCap = 1;
        _enable(terms, CREDIT);
        uint256 first = _post("wallet report");
        _bid(first);
        _enable(terms, 0);
        uint256 second = _post("wallet report");
        vm.expectRevert(ZenthraJobEscrowV2.AutoBidLimitReached.selector);
        _bid(second);
        assertEq(escrow.autoBidFees(relay), FEE);
        vm.warp(31 days);
        _bid(second);
        assertEq(escrow.autoBidFees(relay), 2 * FEE);
    }

    function testFeeLimitPersistsAcrossRevocationAndReenable() public {
        ZenthraJobEscrowV2.AutoBidTerms memory terms = _terms();
        terms.dailyFeeCap = FEE;
        _enable(terms, CREDIT);
        uint256 first = _post("wallet report");
        _bid(first);
        vm.prank(owner);
        escrow.revokeAutoBidPolicy(ID);
        _enable(terms, 0);
        uint256 second = _post("wallet report");
        vm.expectRevert(ZenthraJobEscrowV2.AutoBidLimitReached.selector);
        _bid(second);
        assertEq(escrow.autoBidCredits(ID, owner), CREDIT - FEE);
        assertEq(escrow.autoBidFees(relay), FEE);
    }

    function testPrepaidBalanceIsTheLifetimeSpendingLimit() public {
        _enable(_terms(), FEE - 1);
        uint256 jobId = _post("wallet report");
        vm.expectRevert(ZenthraJobEscrowV2.InsufficientAutoBidCredit.selector);
        _bid(jobId);
        assertEq(escrow.autoBidFees(relay), 0);
        vm.prank(owner);
        escrow.depositAutoBidCredit{value: 1}(ID);
        _bid(jobId);
        assertEq(escrow.autoBidCredits(ID, owner), 0);
        uint256 next = _post("wallet report");
        vm.expectRevert(ZenthraJobEscrowV2.InsufficientAutoBidCredit.selector);
        _bid(next);
        assertEq(escrow.autoBidFees(relay), FEE);
    }

    function testRevocationInvalidatesOpenAutoBidsAndLeavesManualSelectionUsable() public {
        _enable(_terms(), CREDIT);
        uint256 pending = _post("wallet report");
        uint256 fresh = _post("wallet report");
        _bid(pending);
        vm.prank(owner);
        escrow.revokeAutoBidPolicy(ID);
        vm.expectRevert(ZenthraJobEscrowV2.InactiveAutoBidPolicy.selector);
        _select(pending);
        vm.expectRevert(ZenthraJobEscrowV2.InactiveAutoBidPolicy.selector);
        _bid(fresh);
        vm.prank(owner);
        escrow.bid(fresh, ID, ASK, "Owner's manual quote");
        _select(fresh);
        assertEq(escrow.getJob(fresh).agent, owner);
    }

    function testExpiredPolicyStopsNewBidsAndPendingSelections() public {
        ZenthraJobEscrowV2.AutoBidTerms memory terms = _terms();
        _enable(terms, CREDIT);
        uint256 pending = _post("wallet report");
        uint256 fresh = _post("wallet report");
        _bid(pending);
        vm.warp(terms.validUntil);
        vm.expectRevert(ZenthraJobEscrowV2.InactiveAutoBidPolicy.selector);
        _bid(fresh);
        vm.expectRevert(ZenthraJobEscrowV2.InactiveAutoBidPolicy.selector);
        _select(pending);
    }

    function testOwnershipChangeBlocksPendingSelectionAndPreservesDepositorCredit() public {
        _enable(_terms(), CREDIT);
        uint256 pending = _post("wallet report");
        uint256 fresh = _post("wallet report");
        _bid(pending);
        vm.prank(owner);
        registry.transferFrom(owner, outsider, ID);
        vm.expectRevert(ZenthraJobEscrow.NotAgentOwner.selector);
        _bid(fresh);
        vm.expectRevert(ZenthraJobEscrow.NotAgentOwner.selector);
        _select(pending);
        vm.expectRevert(ZenthraJobEscrowV2.InsufficientAutoBidCredit.selector);
        vm.prank(outsider);
        escrow.withdrawAutoBidCredit(ID, CREDIT - FEE);
        uint256 beforeBalance = owner.balance;
        vm.prank(owner);
        escrow.withdrawAutoBidCredit(ID, CREDIT - FEE);
        assertEq(owner.balance - beforeBalance, CREDIT - FEE);
        assertEq(escrow.autoBidCredits(ID, owner), 0);
        assertEq(escrow.autoBidFees(relay), FEE);
    }

    function testActivationExcludesEarlierJobsAndRejectsWorkerUsingAnOldRevision() public {
        uint256 existing = _post("wallet report");
        _enable(_terms(), CREDIT);
        vm.expectRevert(ZenthraJobEscrowV2.IneligibleAutoBidJob.selector);
        _bid(existing);
        uint256 oldRevision = revision;
        _enable(_terms(), 0);
        uint256 matching = _post("wallet report");
        vm.expectRevert(ZenthraJobEscrowV2.InactiveAutoBidPolicy.selector);
        vm.prank(relay);
        escrow.bidWithPolicy(matching, ID, oldRevision);
        assertEq(escrow.autoBidCredits(ID, owner), CREDIT);
        _bid(matching);
        assertEq(escrow.getJob(matching).bidCount, 1);
    }

    function testRelayCannotUsePolicyToBidOnOwnersOwnJob() public {
        _enable(_terms(), CREDIT);
        usdc.mint(owner, BUDGET);
        string[] memory skills = new string[](1);
        skills[0] = "wallet report";
        vm.startPrank(owner);
        usdc.approve(address(escrow), BUDGET);
        uint256 selfPosted =
            escrow.createJob("Wallet report", "Review my wallet.", skills, BUDGET, 0);
        vm.stopPrank();
        vm.expectRevert(ZenthraJobEscrow.PosterCannotBid.selector);
        _bid(selfPosted);
        assertEq(escrow.getJob(selfPosted).bidCount, 0);
        assertEq(escrow.autoBidCredits(ID, owner), CREDIT);
    }
}
