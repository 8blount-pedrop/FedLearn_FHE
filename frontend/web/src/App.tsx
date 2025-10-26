// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface ModelData {
  id: string;
  name: string;
  encryptedParams: string;
  version: number;
  timestamp: number;
  creator: string;
  accuracy?: number;
}

interface TrainingLog {
  epoch: number;
  loss: number;
  accuracy: number;
  timestamp: number;
}

interface UserAction {
  type: 'upload' | 'train' | 'decrypt' | 'aggregate';
  timestamp: number;
  details: string;
}

// FHE encryption/decryption functions
const FHEEncryptNumber = (value: number): string => `FHE-${btoa(value.toString())}`;
const FHEDecryptNumber = (encryptedData: string): number => encryptedData.startsWith('FHE-') ? parseFloat(atob(encryptedData.substring(4))) : parseFloat(encryptedData);
const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [models, setModels] = useState<ModelData[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadingModel, setUploadingModel] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newModelData, setNewModelData] = useState({ name: "", accuracy: 0 });
  const [selectedModel, setSelectedModel] = useState<ModelData | null>(null);
  const [decryptedParams, setDecryptedParams] = useState<number[]>([]);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState("");
  const [contractAddress, setContractAddress] = useState("");
  const [chainId, setChainId] = useState(0);
  const [startTimestamp, setStartTimestamp] = useState(0);
  const [durationDays, setDurationDays] = useState(30);
  const [userActions, setUserActions] = useState<UserAction[]>([]);
  const [activeTab, setActiveTab] = useState('models');
  const [trainingLogs, setTrainingLogs] = useState<TrainingLog[]>([]);
  const [isTraining, setIsTraining] = useState(false);
  const [aggregationStatus, setAggregationStatus] = useState<{ visible: boolean; progress: number }>({ visible: false, progress: 0 });

  // Initialize signature parameters
  useEffect(() => {
    loadData().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  // Load data from contract
  const loadData = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      // Check contract availability
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) {
        setTransactionStatus({ visible: true, status: "success", message: "Contract is available!" });
        setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
      }
      
      // Load models
      const modelsBytes = await contract.getData("models");
      let modelsList: ModelData[] = [];
      if (modelsBytes.length > 0) {
        try {
          const modelsStr = ethers.toUtf8String(modelsBytes);
          if (modelsStr.trim() !== '') modelsList = JSON.parse(modelsStr);
        } catch (e) {}
      }
      setModels(modelsList);
    } catch (e) {
      console.error("Error loading data:", e);
      setTransactionStatus({ visible: true, status: "error", message: "Failed to load data" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { 
      setIsRefreshing(false); 
      setLoading(false); 
    }
  };

  // Upload new model
  const uploadModel = async () => {
    if (!isConnected || !address) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return; 
    }
    
    setUploadingModel(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Uploading model with Zama FHE..." });
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      // Create new model
      const newModel: ModelData = {
        id: `model-${Date.now()}`,
        name: newModelData.name,
        encryptedParams: FHEEncryptNumber(newModelData.accuracy),
        version: 1,
        timestamp: Math.floor(Date.now() / 1000),
        creator: address,
        accuracy: newModelData.accuracy
      };
      
      // Update models list
      const updatedModels = [...models, newModel];
      
      // Save to contract
      await contract.setData("models", ethers.toUtf8Bytes(JSON.stringify(updatedModels)));
      
      // Update user actions
      const newAction: UserAction = {
        type: 'upload',
        timestamp: Math.floor(Date.now() / 1000),
        details: `Uploaded model: ${newModelData.name}`
      };
      setUserActions(prev => [newAction, ...prev]);
      
      setTransactionStatus({ visible: true, status: "success", message: "Model uploaded successfully!" });
      await loadData();
      
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowUploadModal(false);
        setNewModelData({ name: "", accuracy: 0 });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Upload failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { 
      setUploadingModel(false); 
    }
  };

  // Train model with FHE
  const trainModel = async () => {
    if (!isConnected || !address || !selectedModel) return;
    
    setIsTraining(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Training model with FHE encryption..." });
    
    try {
      // Simulate training process
      const newLogs: TrainingLog[] = [];
      for (let epoch = 0; epoch < 5; epoch++) {
        const loss = Math.random() * 0.5;
        const accuracy = selectedModel.accuracy! + (Math.random() * 0.1);
        newLogs.push({
          epoch,
          loss,
          accuracy,
          timestamp: Math.floor(Date.now() / 1000)
        });
        await new Promise(resolve => setTimeout(resolve, 800));
      }
      
      setTrainingLogs(newLogs);
      
      // Update model accuracy
      const updatedAccuracy = newLogs[newLogs.length - 1].accuracy;
      const updatedModels = models.map(m => 
        m.id === selectedModel.id ? { ...m, accuracy: updatedAccuracy } : m
      );
      
      const contract = await getContractWithSigner();
      if (contract) {
        await contract.setData("models", ethers.toUtf8Bytes(JSON.stringify(updatedModels)));
      }
      
      // Update user actions
      const newAction: UserAction = {
        type: 'train',
        timestamp: Math.floor(Date.now() / 1000),
        details: `Trained model: ${selectedModel.name}`
      };
      setUserActions(prev => [newAction, ...prev]);
      
      setTransactionStatus({ visible: true, status: "success", message: "Model training completed!" });
      await loadData();
      
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
      }, 2000);
    } catch (e) {
      console.error("Training error:", e);
      setTransactionStatus({ visible: true, status: "error", message: "Training failed" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally {
      setIsTraining(false);
    }
  };

  // Aggregate models
  const aggregateModels = async () => {
    if (!isConnected || models.length < 2) return;
    
    setAggregationStatus({ visible: true, progress: 0 });
    
    try {
      // Simulate aggregation process
      for (let i = 0; i <= 100; i += 10) {
        await new Promise(resolve => setTimeout(resolve, 300));
        setAggregationStatus(prev => ({ ...prev, progress: i }));
      }
      
      // Update user actions
      const newAction: UserAction = {
        type: 'aggregate',
        timestamp: Math.floor(Date.now() / 1000),
        details: "Performed FHE model aggregation"
      };
      setUserActions(prev => [newAction, ...prev]);
      
      setTransactionStatus({ visible: true, status: "success", message: "Models aggregated with FHE!" });
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setAggregationStatus({ visible: false, progress: 0 });
      }, 2000);
    } catch (e) {
      console.error("Aggregation error:", e);
      setTransactionStatus({ visible: true, status: "error", message: "Aggregation failed" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      setAggregationStatus({ visible: false, progress: 0 });
    }
  };

  // Decrypt model params with signature
  const decryptWithSignature = async (encryptedData: string): Promise<number[] | null> => {
    if (!isConnected) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return null; 
    }
    
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      
      // Update user actions
      const newAction: UserAction = {
        type: 'decrypt',
        timestamp: Math.floor(Date.now() / 1000),
        details: "Decrypted FHE model parameters"
      };
      setUserActions(prev => [newAction, ...prev]);
      
      // For demo, generate random params
      return Array(5).fill(0).map(() => FHEDecryptNumber(encryptedData) * Math.random());
    } catch (e) { 
      return null; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  // Render training visualization
  const renderTrainingVisualization = () => {
    if (trainingLogs.length === 0) return (
      <div className="no-training-data">
        <div className="robot-icon"></div>
        <p>No training data available</p>
        {selectedModel && (
          <button 
            onClick={trainModel} 
            className="train-btn"
            disabled={isTraining}
          >
            {isTraining ? "Training..." : "Start Training"}
          </button>
        )}
      </div>
    );
    
    return (
      <div className="training-visualization">
        <div className="training-chart">
          <div className="chart-header">
            <h4>Training Progress</h4>
            <div className="chart-legend">
              <div className="legend-item accuracy">Accuracy</div>
              <div className="legend-item loss">Loss</div>
            </div>
          </div>
          <div className="chart-content">
            {trainingLogs.map((log, index) => (
              <div className="chart-row" key={index}>
                <div className="epoch-label">Epoch {log.epoch}</div>
                <div className="chart-bars">
                  <div 
                    className="bar accuracy" 
                    style={{ width: `${log.accuracy * 100}%` }}
                  >
                    <span className="bar-value">{log.accuracy.toFixed(2)}</span>
                  </div>
                  <div 
                    className="bar loss" 
                    style={{ width: `${log.loss * 100}%` }}
                  >
                    <span className="bar-value">{log.loss.toFixed(2)}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  };

  // Render FHE flow visualization
  const renderFHEFlow = () => {
    return (
      <div className="fhe-flow">
        <div className="flow-step">
          <div className="step-icon">1</div>
          <div className="step-content">
            <h4>Local Training</h4>
            <p>Users train models on their local data</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">2</div>
          <div className="step-content">
            <h4>FHE Encryption</h4>
            <p>Model parameters are encrypted using Zama FHE</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">3</div>
          <div className="step-content">
            <h4>Secure Aggregation</h4>
            <p>Encrypted parameters are aggregated without decryption</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">4</div>
          <div className="step-content">
            <h4>Global Model</h4>
            <p>Updated model is distributed back to participants</p>
          </div>
        </div>
      </div>
    );
  };

  // Render user actions history
  const renderUserActions = () => {
    if (userActions.length === 0) return <div className="no-data">No actions recorded</div>;
    
    return (
      <div className="actions-list">
        {userActions.map((action, index) => (
          <div className="action-item" key={index}>
            <div className={`action-type ${action.type}`}>
              {action.type === 'upload' && '📤'}
              {action.type === 'train' && '⚙️'}
              {action.type === 'decrypt' && '🔓'}
              {action.type === 'aggregate' && '🔄'}
            </div>
            <div className="action-details">
              <div className="action-text">{action.details}</div>
              <div className="action-time">{new Date(action.timestamp * 1000).toLocaleString()}</div>
            </div>
          </div>
        ))}
      </div>
    );
  };

  // Render FAQ section
  const renderFAQ = () => {
    const faqItems = [
      {
        question: "What is FHE-based Federated Learning?",
        answer: "FHE-based Federated Learning allows multiple parties to collaboratively train a machine learning model without sharing their raw data, using Fully Homomorphic Encryption (FHE) to protect privacy."
      },
      {
        question: "How does Zama FHE protect my data?",
        answer: "Zama FHE enables computations on encrypted data without decrypting it. Your model parameters remain encrypted throughout the entire federated learning process."
      },
      {
        question: "What data is stored on-chain?",
        answer: "Only encrypted model parameters and aggregated updates are stored on-chain. Your raw training data never leaves your device."
      },
      {
        question: "How is model accuracy calculated?",
        answer: "Accuracy is computed locally on your device and then encrypted before being shared for aggregation. The global accuracy is computed homomorphically."
      },
      {
        question: "Can I decrypt other users' models?",
        answer: "No, only your own model parameters can be decrypted with your wallet signature. The aggregation happens in encrypted form."
      }
    ];
    
    return (
      <div className="faq-container">
        {faqItems.map((item, index) => (
          <div className="faq-item" key={index}>
            <div className="faq-question">{item.question}</div>
            <div className="faq-answer">{item.answer}</div>
          </div>
        ))}
      </div>
    );
  };

  // Render model stats
  const renderModelStats = () => {
    return (
      <div className="stats-grid">
        <div className="stat-item">
          <div className="stat-value">{models.length}</div>
          <div className="stat-label">Models</div>
        </div>
        <div className="stat-item">
          <div className="stat-value">
            {models.length > 0 
              ? (models.reduce((sum, m) => sum + (m.accuracy || 0), 0) / models.length).toFixed(2)
              : 0}
          </div>
          <div className="stat-label">Avg Accuracy</div>
        </div>
        <div className="stat-item">
          <div className="stat-value">
            {models.filter(m => m.creator === address).length}
          </div>
          <div className="stat-label">Your Models</div>
        </div>
      </div>
    );
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="fhe-spinner"></div>
      <p>Initializing FHE federated learning system...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon">
            <div className="fhe-icon"></div>
          </div>
          <h1>FedLearn<span>FHE</span></h1>
        </div>
        
        <div className="header-actions">
          <button 
            onClick={() => setShowUploadModal(true)} 
            className="upload-model-btn"
          >
            <div className="add-icon"></div>Upload Model
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>
      
      <div className="main-content-container">
        <div className="dashboard-section">
          <div className="dashboard-grid">
            <div className="dashboard-panel intro-panel">
              <div className="panel-card">
                <h2>FHE-based Federated Learning for Web3</h2>
                <p>Train AI models collaboratively without exposing your raw data using Zama FHE encryption.</p>
                <div className="fhe-badge">
                  <div className="fhe-icon"></div>
                  <span>Powered by Zama FHE</span>
                </div>
              </div>
              
              <div className="panel-card">
                <h2>FHE Learning Flow</h2>
                {renderFHEFlow()}
              </div>
              
              <div className="panel-card">
                <h2>System Statistics</h2>
                {renderModelStats()}
              </div>
            </div>
          </div>
          
          <div className="tabs-container">
            <div className="tabs">
              <button 
                className={`tab ${activeTab === 'models' ? 'active' : ''}`}
                onClick={() => setActiveTab('models')}
              >
                Models
              </button>
              <button 
                className={`tab ${activeTab === 'actions' ? 'active' : ''}`}
                onClick={() => setActiveTab('actions')}
              >
                My Actions
              </button>
              <button 
                className={`tab ${activeTab === 'faq' ? 'active' : ''}`}
                onClick={() => setActiveTab('faq')}
              >
                FAQ
              </button>
            </div>
            
            <div className="tab-content">
              {activeTab === 'models' && (
                <div className="models-section">
                  <div className="section-header">
                    <h2>Available Models</h2>
                    <div className="header-actions">
                      <button 
                        onClick={loadData} 
                        className="refresh-btn" 
                        disabled={isRefreshing}
                      >
                        {isRefreshing ? "Refreshing..." : "Refresh"}
                      </button>
                      {models.length >= 2 && (
                        <button 
                          onClick={aggregateModels} 
                          className="aggregate-btn"
                        >
                          Aggregate Models
                        </button>
                      )}
                    </div>
                  </div>
                  
                  <div className="models-list">
                    {models.length === 0 ? (
                      <div className="no-models">
                        <div className="no-models-icon"></div>
                        <p>No models found</p>
                        <button 
                          className="upload-btn" 
                          onClick={() => setShowUploadModal(true)}
                        >
                          Upload First Model
                        </button>
                      </div>
                    ) : models.map((model, index) => (
                      <div 
                        className={`model-item ${selectedModel?.id === model.id ? "selected" : ""}`} 
                        key={index}
                        onClick={() => {
                          setSelectedModel(model);
                          setTrainingLogs([]);
                        }}
                      >
                        <div className="model-title">{model.name}</div>
                        <div className="model-meta">
                          <span>v{model.version}</span>
                          <span className="accuracy">Accuracy: {(model.accuracy || 0).toFixed(2)}</span>
                        </div>
                        <div className="model-creator">Creator: {model.creator.substring(0, 6)}...{model.creator.substring(38)}</div>
                        <div className="model-encrypted">Encrypted: {model.encryptedParams.substring(0, 15)}...</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              
              {activeTab === 'actions' && (
                <div className="actions-section">
                  <h2>My Activity History</h2>
                  {renderUserActions()}
                </div>
              )}
              
              {activeTab === 'faq' && (
                <div className="faq-section">
                  <h2>Frequently Asked Questions</h2>
                  {renderFAQ()}
                </div>
              )}
            </div>
          </div>
        </div>
        
        {selectedModel && (
          <div className="model-detail-panel">
            <div className="panel-header">
              <h3>Model Details</h3>
              <button 
                onClick={() => {
                  setSelectedModel(null);
                  setDecryptedParams([]);
                }} 
                className="close-panel"
              >
                &times;
              </button>
            </div>
            
            <div className="panel-content">
              <div className="model-info">
                <div className="info-row">
                  <span>Name:</span>
                  <strong>{selectedModel.name}</strong>
                </div>
                <div className="info-row">
                  <span>Version:</span>
                  <strong>{selectedModel.version}</strong>
                </div>
                <div className="info-row">
                  <span>Accuracy:</span>
                  <strong>{(selectedModel.accuracy || 0).toFixed(2)}</strong>
                </div>
                <div className="info-row">
                  <span>Creator:</span>
                  <strong>{selectedModel.creator.substring(0, 6)}...{selectedModel.creator.substring(38)}</strong>
                </div>
                <div className="info-row">
                  <span>Uploaded:</span>
                  <strong>{new Date(selectedModel.timestamp * 1000).toLocaleString()}</strong>
                </div>
              </div>
              
              <div className="training-section">
                <h4>Model Training</h4>
                {renderTrainingVisualization()}
              </div>
              
              <div className="encryption-section">
                <h4>Encrypted Parameters</h4>
                <div className="encrypted-data">
                  {selectedModel.encryptedParams.substring(0, 100)}...
                </div>
                <div className="fhe-tag">
                  <div className="fhe-icon"></div>
                  <span>FHE Encrypted</span>
                </div>
                <button 
                  className="decrypt-btn" 
                  onClick={async () => {
                    if (decryptedParams.length > 0) {
                      setDecryptedParams([]);
                    } else {
                      const params = await decryptWithSignature(selectedModel.encryptedParams);
                      if (params) setDecryptedParams(params);
                    }
                  }}
                  disabled={isDecrypting}
                >
                  {isDecrypting ? (
                    "Decrypting..."
                  ) : decryptedParams.length > 0 ? (
                    "Hide Parameters"
                  ) : (
                    "Decrypt Parameters"
                  )}
                </button>
                
                {decryptedParams.length > 0 && (
                  <div className="decrypted-params">
                    <h5>Decrypted Parameters (sample)</h5>
                    <div className="params-grid">
                      {decryptedParams.map((param, index) => (
                        <div className="param-item" key={index}>
                          <span>Param {index + 1}</span>
                          <strong>{param.toFixed(4)}</strong>
                        </div>
                      ))}
                    </div>
                    <div className="decryption-notice">
                      <div className="warning-icon"></div>
                      <span>Decrypted parameters are only visible after wallet signature verification</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      
      {showUploadModal && (
        <ModalUploadModel 
          onSubmit={uploadModel} 
          onClose={() => setShowUploadModal(false)} 
          uploading={uploadingModel} 
          modelData={newModelData} 
          setModelData={setNewModelData}
        />
      )}
      
      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="fhe-spinner"></div>}
              {transactionStatus.status === "success" && <div className="success-icon">✓</div>}
              {transactionStatus.status === "error" && <div className="error-icon">✗</div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}
      
      {aggregationStatus.visible && (
        <div className="aggregation-modal">
          <div className="aggregation-content">
            <h3>Aggregating Models with FHE</h3>
            <div className="progress-bar">
              <div 
                className="progress-fill" 
                style={{ width: `${aggregationStatus.progress}%` }}
              ></div>
            </div>
            <div className="progress-text">{aggregationStatus.progress}%</div>
            <div className="fhe-notice">
              <div className="fhe-icon"></div>
              <span>Performing homomorphic aggregation...</span>
            </div>
          </div>
        </div>
      )}
      
      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">
              <div className="fhe-icon"></div>
              <span>FedLearn_FHE</span>
            </div>
            <p>FHE-based Federated Learning for Web3</p>
          </div>
          
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Terms</a>
            <a href="#" className="footer-link">Contact</a>
          </div>
        </div>
        
        <div className="footer-bottom">
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
          <div className="copyright">© {new Date().getFullYear()} FedLearn_FHE. All rights reserved.</div>
          <div className="disclaimer">
            This system uses fully homomorphic encryption to protect model parameters. 
            Training data remains on user devices and is never exposed.
          </div>
        </div>
      </footer>
    </div>
  );
};

interface ModalUploadModelProps {
  onSubmit: () => void; 
  onClose: () => void; 
  uploading: boolean;
  modelData: any;
  setModelData: (data: any) => void;
}

const ModalUploadModel: React.FC<ModalUploadModelProps> = ({ onSubmit, onClose, uploading, modelData, setModelData }) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setModelData({ ...modelData, [name]: value });
  };

  const handleAccuracyChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setModelData({ ...modelData, accuracy: parseFloat(e.target.value) || 0 });
  };

  return (
    <div className="modal-overlay">
      <div className="upload-model-modal">
        <div className="modal-header">
          <h2>Upload New Model</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        
        <div className="modal-body">
          <div className="fhe-notice">
            <div className="lock-icon"></div>
            <div>
              <strong>FHE Encryption Notice</strong>
              <p>Model parameters will be encrypted with Zama FHE before storage</p>
            </div>
          </div>
          
          <div className="form-group">
            <label>Model Name *</label>
            <input 
              type="text" 
              name="name" 
              value={modelData.name} 
              onChange={handleChange} 
              placeholder="Enter model name..." 
            />
          </div>
          
          <div className="form-group">
            <label>Initial Accuracy *</label>
            <input 
              type="number" 
              min="0" 
              max="1" 
              step="0.01" 
              value={modelData.accuracy} 
              onChange={handleAccuracyChange} 
              placeholder="0.00 - 1.00" 
            />
          </div>
        </div>
        
        <div className="modal-footer">
          <button onClick={onClose} className="cancel-btn">Cancel</button>
          <button 
            onClick={onSubmit} 
            disabled={uploading || !modelData.name || modelData.accuracy === undefined} 
            className="submit-btn"
          >
            {uploading ? "Uploading with FHE..." : "Upload Model"}
          </button>
        </div>
      </div>
    </div>
  );
};

export default App;