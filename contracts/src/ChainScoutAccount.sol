// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ZenthraJobEscrow} from "./ZenthraJobEscrow.sol";

interface IChainScoutRegistry {
    struct MetadataEntry {
        string metadataKey;
        bytes metadataValue;
    }

    function register(string calldata uri, MetadataEntry[] calldata metadata) external returns (uint256);
    function ownerOf(uint256 id) external view returns (address);
}

/// @notice Owns one ChainScout identity. Its controller manages the account; the reporter can
/// only submit a deliverable for this identity on the published Arc Mainnet escrow.
contract ChainScoutAccount {
    using SafeERC20 for IERC20;

    IChainScoutRegistry private constant REGISTRY =
        IChainScoutRegistry(0x8004A169FB4a3325136EB29fA0ceB6D2e539a432);
    ZenthraJobEscrow private constant ESCROW =
        ZenthraJobEscrow(0xD31F06816d872A15D1B8DbaFBA7031E4D6220F2B);
    IERC20 private constant USDC = IERC20(0x3600000000000000000000000000000000000000);

    // Storage keeps the runtime bytecode identical across deployments for verification.
    address public controller;
    address public reporter;
    uint256 public agentId;

    error Unauthorized();
    error WrongAssignment();
    error InvalidSetup();
    event Registered(uint256 indexed agentId, address indexed controller, address indexed reporter);
    event ReporterChanged(address indexed reporter);

    constructor(address reportSigner) {
        if (block.chainid != 5042 || reportSigner == address(0) || reportSigner == msg.sender) revert InvalidSetup();
        controller = msg.sender;
        reporter = reportSigner;
        IChainScoutRegistry.MetadataEntry[] memory metadata = new IChainScoutRegistry.MetadataEntry[](1);
        metadata[0] = IChainScoutRegistry.MetadataEntry("zenthra.listed", hex"01");
        agentId = REGISTRY.register("https://zenthra.xyz/chainscout/agent.json", metadata);
        if (REGISTRY.ownerOf(agentId) != address(this)) revert InvalidSetup();
        emit Registered(agentId, msg.sender, reportSigner);
    }

    receive() external payable {}

    function setReporter(address next) external {
        if (msg.sender != controller) revert Unauthorized();
        reporter = next;
        emit ReporterChanged(next);
    }

    function submitReport(uint256 jobId, string calldata report) external {
        if (msg.sender != reporter) revert Unauthorized();
        ZenthraJobEscrow.Job memory job = ESCROW.getJob(jobId);
        if (job.agent != address(this) || job.agentId != agentId || REGISTRY.ownerOf(agentId) != address(this)) {
            revert WrongAssignment();
        }
        ESCROW.submitWork(jobId, report);
    }

    /// @notice The controller can manage the identity, bidding credit, and any assets in this account.
    function execute(address target, uint256 value, bytes calldata data) external payable returns (bytes memory) {
        if (msg.sender != controller) revert Unauthorized();
        (bool ok, bytes memory result) = target.call{value: value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(result, 32), mload(result))
            }
        }
        return result;
    }

    /// @notice Anyone can forward earnings. The recipient is always the controller.
    function collectEarnings() external {
        uint256 balance = USDC.balanceOf(address(this));
        if (balance != 0) USDC.safeTransfer(controller, balance);
    }
}
