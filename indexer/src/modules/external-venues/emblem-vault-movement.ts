import type { WrapperOrder, WrapperTransfer } from './wrapper-sales';

export interface EmblemVaultMovement {
  tokenId: string;
  txHash: string;
  blockHash: string;
  blockNumber: number;
  txIndex: number;
  calledContract: string | null;
  timestamp: string;
  transfers: WrapperTransfer[];
  orders: (Omit<WrapperOrder, 'price'> & { price: string })[];
}

export interface PendingEmblemVaultMovement {
  movement: EmblemVaultMovement;
  attempts: number;
}
