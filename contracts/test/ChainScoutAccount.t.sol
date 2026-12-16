// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ChainScoutAccount, IChainScoutRegistry} from "../src/ChainScoutAccount.sol";
import {ZenthraJobEscrow} from "../src/ZenthraJobEscrow.sol";
import {ZenthraJobEscrowV2} from "../src/v2/ZenthraJobEscrowV2.sol";
import {EscrowTestUSDC} from "./ZenthraJobEscrow.t.sol";

contract ChainScoutTestRegistry is ERC721("Test identities", "AGENT") {
    mapping(uint256 => mapping(string => bytes)) private metadata;
    uint256 private last;
    function register(string calldata, IChainScoutRegistry.MetadataEntry[] calldata entries) external returns (uint256 id) {
        id = ++last;
        _safeMint(msg.sender, id);
        for (uint256 i; i < entries.length; ++i) metadata[id][entries[i].metadataKey] = entries[i].metadataValue;
    }
    function getMetadata(uint256 id, string calldata key) external view returns (bytes memory) { return metadata[id][key]; }
}

contract ChainScoutAccountTest is Test {
    ChainScoutTestRegistry private constant REG = ChainScoutTestRegistry(0x8004A169FB4a3325136EB29fA0ceB6D2e539a432);
    EscrowTestUSDC private constant TOKEN = EscrowTestUSDC(0x3600000000000000000000000000000000000000);
    ZenthraJobEscrowV2 private constant BOARD = ZenthraJobEscrowV2(0xD31F06816d872A15D1B8DbaFBA7031E4D6220F2B);
    address private owner = makeAddr("controller");
    address private reporter = makeAddr("reporter");
    address private poster = makeAddr("poster");
    ChainScoutAccount private agent;
    uint256 private id;
    uint256 private job;

    function setUp() public {
        vm.chainId(5042);
        vm.etch(address(REG), address(new ChainScoutTestRegistry()).code);
        vm.etch(address(TOKEN), address(new EscrowTestUSDC()).code);
        vm.etch(address(BOARD), address(new ZenthraJobEscrowV2(address(REG), address(TOKEN))).code);
        vm.deal(owner, 1 ether);
        vm.startPrank(owner);
        agent = new ChainScoutAccount(reporter);
        id = agent.agentId();
        ZenthraJobEscrowV2.AutoBidTerms memory terms = ZenthraJobEscrowV2.AutoBidTerms(
            reporter, "wallet report", 1e6, 0.01 ether, 0.01 ether, 1, uint64(block.timestamp + 7 days)
        );
        agent.execute{value: 0.01 ether}(address(BOARD), 0.01 ether, abi.encodeCall(BOARD.setAutoBidPolicy, (id, terms)));
        vm.stopPrank();
        TOKEN.mint(poster, 2e6);
        vm.startPrank(poster);
        TOKEN.approve(address(BOARD), 2e6);
        string[] memory skills = new string[](1);
        skills[0] = "wallet report";
        job = BOARD.createJob("Wallet report", "Wallet 0x1111111111111111111111111111111111111111", skills, 2e6, 0);
        vm.stopPrank();
        vm.prank(reporter);
        BOARD.bidWithPolicy(job, id, 1);
    }

    function testAcceptedReportPaysControllerAndReturnsUnusedBudget() public {
        assertEq(REG.ownerOf(id), address(agent));
        assertEq(REG.getMetadata(id, "zenthra.listed"), hex"01");
        vm.prank(poster); BOARD.acceptBid(job, 0);
        vm.prank(reporter); agent.submitReport(job, "A deterministic wallet report.");
        assertEq(uint8(BOARD.getJob(job).status), uint8(ZenthraJobEscrow.Status.Submitted));
        vm.prank(poster); BOARD.approve(job);
        assertEq(TOKEN.balanceOf(address(agent)), 1e6);
        vm.prank(reporter); agent.collectEarnings();
        assertEq(TOKEN.balanceOf(owner), 1e6);
        assertEq(TOKEN.balanceOf(poster), 1e6);
        assertEq(TOKEN.balanceOf(reporter), 0);
    }

    function testReporterCannotControlAgentOrPayoutAndCannotSubmitBeforeSelection() public {
        vm.startPrank(reporter);
        vm.expectRevert(ChainScoutAccount.Unauthorized.selector); agent.execute(address(REG), 0, "");
        vm.expectRevert(ChainScoutAccount.Unauthorized.selector); agent.setReporter(reporter);
        vm.expectRevert(ChainScoutAccount.WrongAssignment.selector); agent.submitReport(job, "premature");
        vm.stopPrank();
        vm.prank(poster); BOARD.acceptBid(job, 0);
        vm.prank(poster); vm.expectRevert(ChainScoutAccount.Unauthorized.selector); agent.submitReport(job, "wrong sender");
        vm.prank(owner); agent.setReporter(address(0));
        vm.prank(reporter); vm.expectRevert(ChainScoutAccount.Unauthorized.selector); agent.submitReport(job, "revoked");
        vm.prank(owner); agent.setReporter(reporter);
        vm.prank(reporter); agent.submitReport(job, "A deterministic report.");
        vm.prank(reporter); vm.expectRevert(); agent.submitReport(job, "duplicate");
        vm.prank(poster); BOARD.reject(job);
        assertEq(TOKEN.balanceOf(poster), 2e6);
    }

    function testTransferredIdentityOrExpiredDeliveryCannotSubmit() public {
        vm.prank(poster); BOARD.acceptBid(job, 0);
        vm.prank(owner);
        agent.execute(address(REG), 0, abi.encodeCall(REG.transferFrom, (address(agent), owner, id)));
        vm.prank(reporter); vm.expectRevert(ChainScoutAccount.WrongAssignment.selector); agent.submitReport(job, "transferred");
        vm.prank(owner); REG.transferFrom(owner, address(agent), id);
        vm.warp(block.timestamp + 14 days);
        vm.prank(reporter); vm.expectRevert(); agent.submitReport(job, "late");
    }
}
