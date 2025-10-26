pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract FedLearn_FHE is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    address public owner;
    mapping(address => bool) public isProvider;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    struct Batch {
        bool isOpen;
        uint256 dataCount;
        euint32 encryptedSum;
    }
    mapping(uint256 => Batch) public batches;
    uint256 public currentBatchId;
    uint256 public constant MAX_BATCH_SIZE = 100;

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event ContractPaused(address indexed account);
    event ContractUnpaused(address indexed account);
    event CooldownSecondsChanged(uint256 oldCooldownSeconds, uint256 newCooldownSeconds);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event DataSubmitted(address indexed provider, uint256 indexed batchId, uint256 encryptedValue);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId, uint256 decryptedSum);

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchClosedOrFull();
    error BatchNotClosed();
    error ReplayAttempt();
    error StateMismatch();
    error InvalidBatchId();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier checkSubmissionCooldown() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    modifier checkDecryptionCooldown() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    constructor() {
        owner = msg.sender;
        isProvider[msg.sender] = true;
        emit ProviderAdded(msg.sender);
        cooldownSeconds = 60; // Default cooldown
    }

    function transferOwnership(address newOwner) external onlyOwner {
        address previousOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(previousOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        if (!isProvider[provider]) {
            isProvider[provider] = true;
            emit ProviderAdded(provider);
        }
    }

    function removeProvider(address provider) external onlyOwner {
        if (isProvider[provider]) {
            isProvider[provider] = false;
            emit ProviderRemoved(provider);
        }
    }

    function pause() external onlyOwner whenNotPaused {
        paused = true;
        emit ContractPaused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit ContractUnpaused(msg.sender);
    }

    function setCooldownSeconds(uint256 newCooldownSeconds) external onlyOwner {
        emit CooldownSecondsChanged(cooldownSeconds, newCooldownSeconds);
        cooldownSeconds = newCooldownSeconds;
    }

    function openBatch() external onlyOwner whenNotPaused {
        currentBatchId++;
        batches[currentBatchId] = Batch({isOpen: true, dataCount: 0, encryptedSum: FHE.asEuint32(0)});
        emit BatchOpened(currentBatchId);
    }

    function closeBatch(uint256 batchId) external onlyOwner whenNotPaused {
        if (batchId != currentBatchId) revert InvalidBatchId();
        Batch storage batch = batches[batchId];
        if (!batch.isOpen || batch.dataCount == 0) revert BatchClosedOrFull(); // Or specific error
        batch.isOpen = false;
        emit BatchClosed(batchId);
    }

    function submitData(uint256 batchId, uint256 encryptedValue) external onlyProvider whenNotPaused checkSubmissionCooldown {
        Batch storage batch = batches[batchId];
        if (!batch.isOpen || batch.dataCount >= MAX_BATCH_SIZE) revert BatchClosedOrFull();

        euint32 memory encryptedValueEUint32 = FHE.asEuint32(encryptedValue);
        batch.encryptedSum = FHE.add(batch.encryptedSum, encryptedValueEUint32);
        batch.dataCount++;

        lastSubmissionTime[msg.sender] = block.timestamp;
        emit DataSubmitted(msg.sender, batchId, encryptedValue);
    }

    function requestBatchSumDecryption(uint256 batchId) external onlyOwner whenNotPaused checkDecryptionCooldown {
        Batch storage batch = batches[batchId];
        if (batch.isOpen || batch.dataCount == 0) revert BatchNotClosed();

        euint32 memory sumToDecrypt = batch.encryptedSum;
        bytes32[] memory cts = new bytes32[](1);
        cts[0] = FHE.toBytes32(sumToDecrypt);

        bytes32 stateHash = _hashCiphertexts(cts);
        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);

        decryptionContexts[requestId] = DecryptionContext({batchId: batchId, stateHash: stateHash, processed: false});
        lastDecryptionRequestTime[msg.sender] = block.timestamp;
        emit DecryptionRequested(requestId, batchId);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        if (decryptionContexts[requestId].processed) revert ReplayAttempt();

        // Rebuild ciphertexts for state verification
        uint256 batchId = decryptionContexts[requestId].batchId;
        Batch storage batch = batches[batchId];
        euint32 memory sumToDecrypt = batch.encryptedSum;
        bytes32[] memory cts = new bytes32[](1);
        cts[0] = FHE.toBytes32(sumToDecrypt);

        // State verification
        bytes32 currentHash = _hashCiphertexts(cts);
        if (currentHash != decryptionContexts[requestId].stateHash) revert StateMismatch();

        // Proof verification
        FHE.checkSignatures(requestId, cleartexts, proof);

        // Decode and finalize
        uint256 decryptedSum = abi.decode(cleartexts, (uint256));
        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, batchId, decryptedSum);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 s) internal view {
        FHE.isInitialized(s); // Will revert if not initialized
    }

    function _requireInitialized(euint32 s) internal view {
        FHE.isInitialized(s); // Will revert if not initialized
    }
}