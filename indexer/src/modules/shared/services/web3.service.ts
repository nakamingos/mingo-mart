import { Injectable, Logger } from '@nestjs/common';

import { Account, Chain, ParseAccount, PublicClient, RpcSchema, RpcTransactionReceipt, Transaction, TransactionReceipt, Transport, WriteContractParameters, getAddress, toHex } from 'viem';

import { bridgeL1, pointsL1 } from '@/abi';

import { AppConfigService } from '@/config/config.service';
import { EvmService } from '@/modules/evm/evm.service';

interface GetBlockOptions {
  blockNumber?: number;
  blockHash?: string;
  includeTransactions?: boolean;
}

type GetBlockReturnType<T> = T & {
  transactions?: {transaction: Transaction, receipt: TransactionReceipt}[];
};

@Injectable()
export class Web3Service {

  layer: 'L1' | 'L2';
  client: PublicClient<Transport, Chain, ParseAccount<Account>, RpcSchema>;
  /** Reads complete blocks when the primary RPC cannot (L1 only). */
  private blockBackupClient: PublicClient<Transport, Chain, ParseAccount<Account>, RpcSchema> | null = null;

  constructor(
    private readonly evmSvc: EvmService,
    private readonly configSvc: AppConfigService
  ) {}

  /**
   * Creates a new Web3Service instance for a specific layer.
   * @param layer - The layer to create the service for ('L1' or 'L2').
   * @returns A new Web3Service instance for the specified layer.
   */
  forLayer(layer: 'L1' | 'L2'): Web3Service {
    const service = new Web3Service(this.evmSvc, this.configSvc);
    service.layer = layer;
    service.client = layer === 'L1' ? this.evmSvc.publicClientL1 : this.evmSvc.publicClientL2;
    service.blockBackupClient = layer === 'L1' ? this.evmSvc.publicClientL1Backup : null;
    return service;
  }

  async getBlock({
    blockNumber,
    blockHash,
    includeTransactions,
  }: GetBlockOptions): Promise<GetBlockReturnType<any>> {
    let selector = blockNumber !== undefined
      ? { blockNumber: BigInt(blockNumber) }
      : blockHash ? { blockHash: blockHash as `0x${string}` } : {};
    if (!includeTransactions) return this.client.getBlock(selector);

    let expectedHash = blockNumber === undefined ? blockHash : undefined;
    const readBlock = async (client: Web3Service['client']) => {
      const block = await client.getBlock({ ...selector, includeTransactions: true });
      if (!block.hash || block.number === null
        || (blockNumber !== undefined && block.number !== BigInt(blockNumber))
        || (expectedHash && block.hash !== expectedHash)) {
        throw new Error('RPC returned a different block');
      }

      // If the primary gave us a block, the backup must agree on its hash before we use it.
      expectedHash = block.hash;
      selector = { blockNumber: block.number };
      if (!block.transactions.length) return { ...block, transactions: [] };

      const receipts = await this.getBlockReceipts(client, block.number);
      if (receipts.length !== block.transactions.length) throw new Error('Incomplete block receipts');
      const byHash = new Map(receipts.map(receipt => [receipt.transactionHash, receipt]));
      const transactions = block.transactions.map((transaction, index) => {
        const receipt = byHash.get(transaction.hash);
        if (!receipt || receipt.blockHash !== block.hash || receipt.blockNumber !== block.number
          || receipt.transactionIndex !== index || transaction.transactionIndex !== index
          || transaction.blockHash !== block.hash || transaction.blockNumber !== block.number) {
          throw new Error('Block transactions and receipts disagree');
        }
        return { transaction, receipt };
      });

      return { ...block, transactions };
    };

    try {
      return await readBlock(this.client);
    } catch {
      if (this.blockBackupClient) {
        try {
          return await readBlock(this.blockBackupClient);
        } catch {
          // Keep raw RPC errors out of queue diagnostics.
        }
      }
      const target = blockNumber ?? blockHash ?? 'latest';
      throw new Error(`Could not read a complete ${this.layer} block ${target} from the configured RPCs`);
    }
  }

  private async getBlockReceipts(client: Web3Service['client'], blockNumber: bigint): Promise<TransactionReceipt[]> {
    const receipts = await client.request({
      method: 'eth_getBlockReceipts',
      params: [toHex(blockNumber)],
    }) as RpcTransactionReceipt[] | null;
    if (!Array.isArray(receipts)) throw new Error('No block receipts');

    if (receipts.some(receipt => !receipt || receipt.transactionIndex == null || !Array.isArray(receipt.logs))) {
      throw new Error('Malformed block receipts');
    }

    // Preserve the raw log values used by the indexer's event decoders.
    return receipts.map((receipt) => ({
      blockHash: receipt.blockHash,
      blockNumber: BigInt(receipt.blockNumber),
      contractAddress: receipt.contractAddress,
      cumulativeGasUsed: BigInt(receipt.cumulativeGasUsed),
      from: receipt.from,
      gasUsed: BigInt(receipt.gasUsed),
      logs: receipt.logs,
      logsBloom: receipt.logsBloom,
      status: receipt.status === '0x1' ? 'success' : 'failure',
      to: receipt.to,
      transactionHash: receipt.transactionHash,
      transactionIndex: Number(receipt.transactionIndex),
    })) as unknown as TransactionReceipt[];
  }

  async getTransaction(hash: `0x${string}`): Promise<Transaction> {
    const transaction = await this.client.getTransaction({ hash });
    return transaction;
  }

  async getTransactionReceipt(hash: `0x${string}`): Promise<TransactionReceipt> {
    const receipt = await this.client.getTransactionReceipt({ hash });
    return receipt;
  }

  async waitForTransactionReceipt(hash: `0x${string}`): Promise<TransactionReceipt> {
    const receipt = await this.client.waitForTransactionReceipt({ hash });
    return receipt;
  }

  /**
   * Waits for a specified number of blocks to be mined.
   * @param blocks - The number of blocks to wait for.
   * @returns A promise that resolves when the specified number of blocks have been mined.
   */
  waitNBlocks(blocks: number): Promise<void> {
    return new Promise(async (resolve) => {
      const currentBlock = await this.client.getBlockNumber();
      const targetBlock = currentBlock + BigInt(blocks);

      const unwatch = this.client.watchBlocks({
        onBlock: (block) => {
          Logger.debug(`${Number(targetBlock) - Number(block.number)} blocks remaining`, 'Bridge confirmations');
          if (Number(block.number) >= Number(targetBlock)) {
            unwatch();
            resolve();
          }
        },
      });
    });
  }

  ///////////////////////////////////////////////////////////////////////////////
  // Mingo Mart smart contract interactions /////////////////////////////////////
  ///////////////////////////////////////////////////////////////////////////////

  /**
   * Retrieves the points for a given address.
   * This is only on L1.
   * @param address - The address to retrieve points for.
   * @returns A Promise that resolves to the points for the given address.
   */
  async getPoints(address: `0x${string}`): Promise<bigint> {
    const points = await this.evmSvc.publicClientL1.readContract({
      authorizationList: undefined, // required by viem types without strict mode
      address: this.configSvc.contracts.points.l1 as `0x${string}`,
      abi: pointsL1,
      functionName: 'points',
      args: [address as `0x${string}`],
    });
    return points;
  }

  /**
   * Fetches the nonce for a given address.
   * This is only on L1.
   * @param address - The address to fetch the nonce for.
   * @returns A Promise that resolves to the nonce for the given address.
   */
  async fetchNonce(address: string): Promise<bigint> {
    const nonce = await this.evmSvc.publicClientL1.readContract({
      authorizationList: undefined, // required by viem types without strict mode
      address: this.configSvc.contracts.bridge.l1 as `0x${string}`,
      abi: bridgeL1,
      functionName: 'expectedNonce',
      args: [address as `0x${string}`],
    });
    return nonce as bigint;
  }

  ///////////////////////////////////////////////////////////////////////////////
  // Punk data contract interactions ////////////////////////////////////////////
  ///////////////////////////////////////////////////////////////////////////////

  async getPunkImage(tokenId: number): Promise<any> {
    const punkImage = await this.evmSvc.publicClientL1.readContract({
      authorizationList: undefined, // required by viem types without strict mode
      address: '0x6b34e63787610422f723c0ad919f2e07ce976f20' as `0x${string}`,
      abi: [{
        "inputs": [{ "internalType": "uint16", "name": "index", "type": "uint16" }],
        "name": "punkImage",
        "outputs": [{ "internalType": "bytes", "name": "", "type": "bytes" }],
        "stateMutability": "view",
        "type": "function"
      }],
      functionName: 'punkImage',
      args: [tokenId],
    });
    return punkImage as any;
  }

  async getPunkAttributes(tokenId: number): Promise<any> {
    const punkAttributes = await this.evmSvc.publicClientL1.readContract({
      authorizationList: undefined, // required by viem types without strict mode
      address: '0x6b34e63787610422f723c0ad919f2e07ce976f20' as `0x${string}`,
      abi: [{
        "inputs": [{ "internalType": "uint16", "name": "index", "type": "uint16" }],
        "name": "punkAttributes",
        "outputs": [{ "internalType": "string", "name": "text", "type": "string" }],
        "stateMutability": "view",
        "type": "function"
      }],
      functionName: 'punkAttributes',
      args: [tokenId],
    });
    return punkAttributes as any;
  }

  ///////////////////////////////////////////////////////////////////////////////
  // Utils //////////////////////////////////////////////////////////////////////
  ///////////////////////////////////////////////////////////////////////////////

  /**
   * Retrieves the ENS name associated with the given address.
   * @param address - The Ethereum address.
   * @returns A Promise that resolves to the ENS name if found, or null if not found.
   */
  async getEnsFromAddress(address: string): Promise<string | null> {
    try {
      return await this.evmSvc.publicClientL1.getEnsName({ address: address as `0x${string}` });
    } catch (e) {
      return null;
    }
  }

  validateAddress(address: string): string {
    try {
      return getAddress(address);
    } catch (error) {
      console.log(error);
      return null;
    }
  }

  ///////////////////////////////////////////////////////////////////////////////

  /**
   * Estimates the gas required to execute a write contract operation.
   *
   * @param request - The parameters for the write contract operation.
   * @returns A promise that resolves to the estimated gas value as a number.
   */
  async estimateContractGasL2(request: WriteContractParameters): Promise<number> {
    const gas = await this.evmSvc.publicClientL2.estimateContractGas(request);
    return Number(gas);
  }
}
