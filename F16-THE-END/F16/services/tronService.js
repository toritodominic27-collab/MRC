const { TronWeb } = require('tronweb');
const bip39 = require('bip39');
const hdkey = require('hdkey');
const crypto = require('crypto-js');
require('dotenv').config();

class TronService {
  constructor() {
    // Initialize TronWeb
    const fullNodeUrl = process.env.TRON_NETWORK === 'mainnet'
      ? 'https://api.trongrid.io'
      : 'https://api.shasta.trongrid.io';

    // Initialize without private key first
    const config = {
      fullHost: fullNodeUrl,
      headers: process.env.TRON_API_KEY ? {
        'TRON-PRO-API-KEY': process.env.TRON_API_KEY
      } : {}
    };

    // Only add private key if it exists and is valid
    if (process.env.TRON_PRIVATE_KEY && process.env.TRON_PRIVATE_KEY !== 'your_private_key_here' && process.env.TRON_PRIVATE_KEY.length === 64) {
      config.privateKey = process.env.TRON_PRIVATE_KEY;
    }

    this.tronWeb = new TronWeb(config);

    // USDT Contract Address (TRC20)
    this.usdtContract = process.env.TRON_NETWORK === 'mainnet'
      ? 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' // Mainnet USDT
      : 'TG3XXyExBkPp9nzdajDZsozEu4BkaSJozs'; // Testnet USDT

    this.masterSeed = process.env.MASTER_SEED || 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    // Company's receiving address for payments
    this.companyAddress = process.env.TRON_COMPANY_ADDRESS || 'T9yD14Nj9j7xAB4dbGeiX9hKc4DJJoZi5m'; // Example address
  }

  // Generate unique deposit address for user
  generateUserAddress(userId) {
    try {
      const seed = bip39.mnemonicToSeedSync(this.masterSeed);
      const hdwallet = hdkey.fromMasterSeed(seed);
      const derivationPath = `m/44'/195'/${userId}'/0/0`; // TRON derivation path
      const child = hdwallet.derive(derivationPath);

      const privateKey = child.privateKey.toString('hex');
      const address = this.tronWeb.address.fromPrivateKey(privateKey);

      return {
        address,
        privateKey: this.encryptPrivateKey(privateKey, userId)
      };
    } catch (error) {
      console.error('Error generating user address:', error);
      throw error;
    }
  }

  // Encrypt private key for storage
  encryptPrivateKey(privateKey, userId) {
    const key = crypto.SHA256(this.masterSeed + userId).toString();
    return crypto.AES.encrypt(privateKey, key).toString();
  }

  // Decrypt private key
  decryptPrivateKey(encryptedKey, userId) {
    const key = crypto.SHA256(this.masterSeed + userId).toString();
    const bytes = crypto.AES.decrypt(encryptedKey, key);
    return bytes.toString(crypto.enc.Utf8);
  }

  // Monitor address for USDT deposits
  async monitorDeposits(address, lastBlockNumber = null) {
    try {
      const contract = await this.tronWeb.contract().at(this.usdtContract);

      // Get transfer events to this address
      const events = await contract.Transfer().watch((err, event) => {
        if (err) return console.error('Event error:', err);

        const { result } = event;
        if (result && result.to === this.tronWeb.address.toHex(address)) {
          return {
            txid: event.transaction,
            from: this.tronWeb.address.fromHex(result.from),
            to: this.tronWeb.address.fromHex(result.to),
            amount: this.tronWeb.toBigNumber(result.value).dividedBy(1e6).toNumber(),
            blockNumber: event.block_number,
            timestamp: event.block_timestamp
          };
        }
      });

      return events;
    } catch (error) {
      console.error('Error monitoring deposits:', error);
      return null;
    }
  }

  // Get company receiving address
  getCompanyAddress() {
    return this.companyAddress;
  }

  // Monitor payments to company address
  async monitorPayments(callback) {
    try {
      setInterval(async () => {
        try {
          const transactions = await this.tronWeb.trx.getTransactions(this.companyAddress, 10);

          for (const tx of transactions) {
            if (tx.raw_data && tx.raw_data.contract && tx.raw_data.contract[0]) {
              const contract = tx.raw_data.contract[0];

              if (contract.type === 'TransferContract' || contract.type === 'TriggerSmartContract') {
                // Process payment
                if (callback) {
                  callback({
                    txid: tx.txID,
                    from: this.tronWeb.address.fromHex(contract.parameter.value.owner_address || ''),
                    to: this.tronWeb.address.fromHex(contract.parameter.value.to_address || ''),
                    amount: contract.parameter.value.amount || 0,
                    timestamp: tx.raw_data.timestamp,
                    confirmed: true
                  });
                }
              }
            }
          }
        } catch (error) {
          console.error('Error monitoring payments:', error);
        }
      }, 10000); // Check every 10 seconds
    } catch (error) {
      console.error('Error setting up payment monitoring:', error);
    }
  }

  // Validate TRC20 address
  isValidTRC20Address(address) {
    try {
      return this.tronWeb.isAddress(address) && address.startsWith('T');
    } catch (error) {
      return false;
    }
  }

  // Get USDT balance
  async getUSDTBalance(address) {
    try {
      const contract = await this.tronWeb.contract().at(this.usdtContract);
      const balance = await contract.balanceOf(address).call();
      return this.tronWeb.toBigNumber(balance).dividedBy(1e6).toNumber();
    } catch (error) {
      console.error('Error getting USDT balance:', error);
      return 0;
    }
  }

  // Send USDT from main wallet
  async sendUSDT(toAddress, amount) {
    try {
      const contract = await this.tronWeb.contract().at(this.usdtContract);
      const amountInSun = this.tronWeb.toBigNumber(amount).multipliedBy(1e6);

      const transaction = await contract.transfer(toAddress, amountInSun).send({
        feeLimit: 100000000, // 100 TRX fee limit
        callValue: 0
      });

      return {
        success: true,
        txid: transaction,
        amount,
        to: toAddress
      };
    } catch (error) {
      console.error('Error sending USDT:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }

  // Get transaction details
  async getTransaction(txid) {
    try {
      const transaction = await this.tronWeb.trx.getTransaction(txid);
      const transactionInfo = await this.tronWeb.trx.getTransactionInfo(txid);

      return {
        transaction,
        info: transactionInfo,
        confirmed: transactionInfo && transactionInfo.blockNumber > 0
      };
    } catch (error) {
      console.error('Error getting transaction:', error);
      return null;
    }
  }

  // Validate TRON address
  isValidAddress(address) {
    return this.tronWeb.isAddress(address);
  }

  // Get network info
  getNetworkInfo() {
    return {
      network: process.env.TRON_NETWORK,
      usdtContract: this.usdtContract,
      explorerUrl: process.env.TRON_NETWORK === 'mainnet'
        ? 'https://tronscan.org/#/transaction/'
        : 'https://shasta.tronscan.org/#/transaction/'
    };
  }
}

module.exports = new TronService();