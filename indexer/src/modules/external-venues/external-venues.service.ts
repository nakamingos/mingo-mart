import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';

import { ContractEventName, DecodeEventLogReturnType, Log, Transaction, TransactionReceipt, decodeEventLog, erc721Abi, toHex, zeroAddress } from 'viem';
import { ExtractAbiEvent } from 'abitype';

import { AppConfigService } from '@/config/config.service';
import { StorageService } from '@/modules/storage/storage.service';
import { Event, WrappedEthscription, WrappedEthscriptionUpsert } from '@/modules/storage/models/db';
import { getLogEventId } from '@/utils/event-id';
import { getWrapperSales, WrapperOrder, WrapperTransfer } from '@/modules/external-venues/wrapper-sales';
import type { EmblemVaultMovement } from './emblem-vault-movement';

import {
  MEMESCRIBE_MARKET_ADDRESS_L1,
  memescribeMarketL1,
  EMBLEM_VAULT_METADATA_BASE_URL,
  EMBLEM_VAULT_WRAPPER_ADDRESS_L1,
  ETHERPHUNKS_MARKET_ADDRESS_L1,
  ETCH_MARKET_ADDRESS_L1,
  ETHSCRIPTIONS_MARKET_ADDRESS_L1,
  ETHSCRIPTIONS_TRANSFER_PROXY_ADDRESS_L1,
  ETH_ADDRESS,
  OPENSEA_SEAPORT_ADDRESSES_L1,
  ORDEX_MARKET_ADDRESS_L1,
  WETH_ADDRESS_L1,
  BLUR_EXCHANGE_ADDRESS_L1,
  blurExchangeL1,
  etchMarketL1,
  etherPhunksMarketL1,
  ethscriptionsMarketL1,
  ethscriptionsTransferProxyL1,
  ordexMarketL1,
  seaportL1,
} from './external-venues.constants';

type EmblemVaultBalance = {
  coin?: string;
  id?: string;
  name?: string;
  number?: number;
};

type EmblemVaultMetadata = {
  tokenId?: string;
  status?: string;
  values?: EmblemVaultBalance[];
  addresses?: Array<{ address?: string }>;
  ownershipInfo?: {
    owner?: string;
    contract?: string;
    status?: string;
    balances?: EmblemVaultBalance[];
  };
  targetContract?: Record<string, any>;
};

export type EmblemVaultMapping = {
  /** Every ethscription in the vault */
  hashIds: string[];
  wrapperVenue: 'emblem-vault';
  wrapperContract: string;
  wrapperTokenId: string;
  vaultAddress: string | null;
  wrappedOwner: string | null;
  status: string | null;
  metadataUrl: string;
  metadata: null;
};

type SeaportItem = {
  itemType: number;
  token: string;
  identifier: bigint;
  amount: bigint;
};

type BlurOrder = {
  trader: string;
  side: number;
  collection: string;
  tokenId: bigint;
  paymentToken: string;
  price: bigint;
};

const ERC721_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
class EmblemMetadataError extends Error {}

@Injectable()
export class ExternalVenuesService implements OnModuleInit, OnModuleDestroy {
  private emblemRetryTimer: ReturnType<typeof setInterval> | null = null;
  private retryingEmblemMovements = false;
  private emblemMetadataRetryAt = 0;


  constructor(
    private readonly configSvc: AppConfigService,
    private readonly storageSvc: StorageService,
  ) {}

  async processExternalVenueEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<Event[]> {
    if (this.configSvc.chain.chainIdL1 !== 1) return [];

    await this.processEmblemVaultWrapperEvents(transaction, receipt, createdAt);

    const events = [
      ...await this.processEtherPhunksMarketEvents(transaction, receipt, createdAt),
      ...await this.processEthscriptionsMarketEvents(transaction, receipt, createdAt),
      ...await this.processEtchMarketEvents(transaction, receipt, createdAt),
      ...await this.processOrdexMarketEvents(transaction, receipt, createdAt),
      ...await this.processMemeScribeMarketEvents(transaction, receipt, createdAt),
    ];

    return events.sort((a, b) => a.txId.localeCompare(b.txId));
  }

  onModuleInit(): void {
    if (this.configSvc.chain.chainIdL1 === 1 && this.configSvc.features.queue) {
      this.emblemRetryTimer = setInterval(() => void this.retryEmblemVaultMovements(), 15_000);
    }
  }

  onModuleDestroy(): void {
    if (this.emblemRetryTimer) clearInterval(this.emblemRetryTimer);
  }

  async resolveEmblemVaultToken(wrapperTokenId: string | bigint): Promise<EmblemVaultMapping> {
    const tokenId = wrapperTokenId.toString();
    if (Date.now() < this.emblemMetadataRetryAt) throw new EmblemMetadataError('Emblem metadata is cooling down');
    const metadataUrl = `${EMBLEM_VAULT_METADATA_BASE_URL}/${tokenId}`;
    let metadata: EmblemVaultMetadata;
    try {
      const response = await fetch(metadataUrl, { signal: AbortSignal.timeout(8_000) });
      if (!response.ok) {
        if (response.status === 429 || response.status === 503) {
          const header = response.headers.get('retry-after') || '';
          const deadline = /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header);
          this.emblemMetadataRetryAt = Math.max(Date.now() + 30_000, Number.isFinite(deadline) ? deadline : 0);
        }
        throw new Error(`HTTP ${response.status}`);
      }
      metadata = await response.json();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new EmblemMetadataError(`Could not read Emblem Vault ${tokenId}: ${reason}`);
    }

    const balances = metadata?.ownershipInfo?.balances;
    if (!Array.isArray(metadata?.values) && !Array.isArray(balances)) {
      throw new EmblemMetadataError(`Emblem Vault ${tokenId} metadata has no asset list`);
    }
    const assets = [...(Array.isArray(metadata.values) ? metadata.values : []), ...(Array.isArray(balances) ? balances : [])];
    const hashIds = new Set<string>();
    for (const asset of assets) {
      if (asset?.coin !== 'ethscription') continue;
      if (!/^0x[0-9a-f]{64}$/i.test(asset.id ?? '')) {
        throw new EmblemMetadataError(`Emblem Vault ${tokenId} metadata has an invalid ethscription ID`);
      }
      hashIds.add(asset.id.toLowerCase());
    }

    const contract = metadata.targetContract?.['1'] || metadata.ownershipInfo?.contract || EMBLEM_VAULT_WRAPPER_ADDRESS_L1;
    const vaultAddress = metadata.addresses?.[0]?.address;
    if (typeof contract !== 'string' || contract.toLowerCase() !== EMBLEM_VAULT_WRAPPER_ADDRESS_L1
        || (metadata.tokenId != null && String(metadata.tokenId) !== tokenId)
        || !/^0x[0-9a-f]{40}$/i.test(vaultAddress ?? '')) {
      throw new EmblemMetadataError(`Emblem Vault ${tokenId} metadata has an invalid wrapper or custody address`);
    }
    return {
      hashIds: [...hashIds],
      wrapperVenue: 'emblem-vault',
      wrapperContract: EMBLEM_VAULT_WRAPPER_ADDRESS_L1,
      wrapperTokenId: tokenId,
      vaultAddress: vaultAddress.toLowerCase(),
      wrappedOwner: /^0x[0-9a-f]{40}$/i.test(metadata.ownershipInfo?.owner ?? '') ? metadata.ownershipInfo.owner.toLowerCase() : null,
      status: metadata.ownershipInfo?.status || metadata.status || null,
      metadataUrl,
      metadata: null,
    };
  }

  /** Index the complete metadata result before marking this vault resolved. */
  private async readEmblemVaultMembers(tokenId: string, movement?: EmblemVaultMovement): Promise<WrappedEthscriptionUpsert[]> {
    const stored = await this.storageSvc.getWrappedEthscriptionsByWrapper('emblem-vault', EMBLEM_VAULT_WRAPPER_ADDRESS_L1, tokenId);
    if (movement && stored.length && await this.storageSvc.isEmblemVaultResolved(tokenId)) return stored;

    const { hashIds, ...mapping } = await this.resolveEmblemVaultToken(tokenId);
    const known = await this.storageSvc.checkEthscriptionsExistsByHashIds(hashIds);
    const indexed = new Set((known ?? []).map(item => item.hashId));
    const inCustody = await this.storageSvc.getItemsInEmblemVault(mapping.vaultAddress, movement);
    const present = new Map(stored.map(row => [row.hashId, row]));
    const members = new Set([...present.keys(), ...hashIds.filter(hashId => indexed.has(hashId)), ...inCustody]);

    // Keep the recorded primary member first, followed by new members in metadata order.
    return [...members].map(hashId => {
      const row = present.get(hashId);
      return {
        ...(row ?? {
          ...mapping, hashId, active: true,
          wrappedAtBlock: null, unwrappedAtBlock: null, wrappedTxHash: null, unwrappedTxHash: null,
        }),
        vaultAddress: mapping.vaultAddress,
        lastMetadataSyncAt: new Date(),
      };
    });
  }

  /** Manual discovery can add members but can't displace a newer wrap. */
  async syncEmblemVaultToken(wrapperTokenId: string | bigint): Promise<WrappedEthscription[]> {
    if (this.configSvc.chain.chainIdL1 !== 1) return [];
    const tokenId = wrapperTokenId.toString();
    const members = await this.readEmblemVaultMembers(tokenId);
    await this.storageSvc.applyEmblemVaultMovement(tokenId, members, []);
    return this.storageSvc.getWrappedEthscriptionsByWrapper('emblem-vault', EMBLEM_VAULT_WRAPPER_ADDRESS_L1, tokenId);
  }

  private async retryEmblemVaultMovements(): Promise<void> {
    if (this.retryingEmblemMovements || Date.now() < this.emblemMetadataRetryAt) return;
    this.retryingEmblemMovements = true;
    try {
      for (const record of await this.storageSvc.getPendingEmblemVaultMovements()) {
        if (Date.now() < this.emblemMetadataRetryAt) break;
        try {
          await this.indexEmblemVaultMovement(record.movement, record.attempts);
        } catch (error) {
          await this.deferEmblemVaultMovement(record.movement, record.attempts, error);
        }
      }
    } catch (error) {
      Logger.warn(error instanceof Error ? error.message : 'Could not retry pending Emblem Vault transfers', ExternalVenuesService.name);
    } finally {
      this.retryingEmblemMovements = false;
    }
  }

  private async processEmblemVaultWrapperEvents(transaction: Transaction, receipt: TransactionReceipt, createdAt: Date): Promise<void> {
    const transfers = new Map<string, WrapperTransfer[]>();
    for (const log of receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof erc721Abi, 'Transfer'>>[]) {
      if (log.address.toLowerCase() !== EMBLEM_VAULT_WRAPPER_ADDRESS_L1 || log.topics[0] !== ERC721_TRANSFER_TOPIC) continue;
      const decoded = decodeEventLog({
        abi: erc721Abi, eventName: 'Transfer', data: log.data, topics: log.topics,
      });
      const { tokenId, from, to } = decoded.args;
      const key = tokenId.toString();
      const entries = transfers.get(key) ?? [];
      entries.push({ from: from.toLowerCase(), to: to.toLowerCase(), logIndex: Number(log.logIndex) });
      transfers.set(key, entries);
    }

    for (const [tokenId, entries] of transfers) {
      const orders = [
        ...this.getOpenSeaWrapperOrders(receipt, tokenId),
        ...this.getBlurWrapperOrders(receipt, tokenId),
      ].map(order => ({ ...order, price: order.price.toString() }));
      await this.indexEmblemVaultMovement({
        tokenId,
        txHash: transaction.hash.toLowerCase(),
        blockHash: transaction.blockHash.toLowerCase(),
        blockNumber: Number(transaction.blockNumber),
        txIndex: transaction.transactionIndex,
        calledContract: transaction.to,
        timestamp: createdAt.toISOString(),
        transfers: entries.sort((a, b) => a.logIndex - b.logIndex),
        orders,
      });
    }
  }

  private async indexEmblemVaultMovement(movement: EmblemVaultMovement, attempts = 0): Promise<void> {
    const { tokenId, blockNumber, blockHash, txIndex, txHash } = movement;
    let members: WrappedEthscriptionUpsert[];
    try {
      members = await this.readEmblemVaultMembers(tokenId, movement);
    } catch (error) {
      if (!(error instanceof EmblemMetadataError)) throw error;
      await this.deferEmblemVaultMovement(movement, attempts, error);
      return;
    }

    const txn = { hash: txHash, transactionIndex: txIndex };
    const base = { txHash, txIndex, blockHash, blockNumber, blockTimestamp: new Date(movement.timestamp) };
    const last = movement.transfers.at(-1);
    const mint = movement.transfers.find(transfer => transfer.from === zeroAddress);
    const unwrapped = last.to === zeroAddress;
    const wraps = members.map(member => ({
      ...member,
      active: !unwrapped,
      status: unwrapped ? 'unwrapped' : member.status === 'unwrapped' ? 'minted' : member.status || 'minted',
      wrappedOwner: unwrapped ? null : last.to,
      wrappedAtBlock: member.wrappedAtBlock ?? (mint ? blockNumber : null),
      wrappedTxHash: member.wrappedTxHash ?? (mint ? txHash : null),
      unwrappedAtBlock: unwrapped ? blockNumber : null,
      unwrappedTxHash: unwrapped ? txHash : null,
    }));
    const events: Event[] = movement.transfers.flatMap(transfer => members.map(({ hashId }) => ({
      ...base,
      txId: getLogEventId(txn, transfer.logIndex, hashId),
      type: transfer.from === zeroAddress ? 'wrapped' : transfer.to === zeroAddress ? 'unwrapped' : 'transfer',
      venue: 'emblem-vault',
      hashId,
      from: transfer.from,
      to: transfer.to,
      value: null,
    })));
    if (members.length) {
      const { hashId } = members[0];
      const orders = movement.orders.map(order => ({ ...order, price: BigInt(order.price) }));
      for (const sale of getWrapperSales(movement.transfers, orders, movement.calledContract)) {
        events.push({ ...base, txId: getLogEventId(txn, sale.logIndex, hashId),
          type: 'HashBought', venue: sale.venue, hashId, from: sale.from, to: sale.to, value: sale.price.toString() });
      }
    }

    await this.storageSvc.applyEmblemVaultMovement(tokenId, wraps, events, movement);
  }

  private async deferEmblemVaultMovement(movement: EmblemVaultMovement, attempts: number, error: unknown): Promise<void> {
    const delay = Math.min(3_600_000, 15_000 * 2 ** Math.min(attempts, 8));
    const retryAt = new Date(Math.max(Date.now() + delay, this.emblemMetadataRetryAt));
    await this.storageSvc.deferEmblemVaultMovement(movement, attempts + 1, retryAt);
    const reason = error instanceof Error ? error.message : 'database write failed';
    Logger.warn(`Deferred Emblem Vault ${movement.tokenId} transfer ${movement.txHash}: ${reason}`, ExternalVenuesService.name);
  }

  private getOpenSeaWrapperOrders(receipt: TransactionReceipt, wrapperTokenId: string): WrapperOrder[] {
    const seaportLogs = (receipt.logs as Log[]).filter((log) => OPENSEA_SEAPORT_ADDRESSES_L1.has(log.address.toLowerCase()));

    return seaportLogs.flatMap((log): WrapperOrder[] => {
      let decoded: DecodeEventLogReturnType<typeof seaportL1, 'OrderFulfilled'>;
      try {
        decoded = decodeEventLog({
          abi: seaportL1,
          data: log.data,
          topics: (log as any).topics,
        }) as DecodeEventLogReturnType<typeof seaportL1, 'OrderFulfilled'>;
      } catch (error) {
        Logger.warn('Could not decode OpenSea Seaport order log', receipt.transactionHash);
        return [];
      }

      if (decoded.eventName !== 'OrderFulfilled') return [];

      const { offerer, offer, consideration } = decoded.args;
      const isListing = this.includesWrapperToken(offer, wrapperTokenId);
      if (!isListing && !this.includesWrapperToken(consideration, wrapperTokenId)) return [];

      // A listing's price is everything the buyer pays. An offer's price is what the buyer offered,
      // which already includes the fees listed in its consideration.
      const price = this.getPaymentAmount(isListing ? consideration : offer);
      if (price <= BigInt(0)) {
        Logger.warn('OpenSea wrapper sale missing payment amount', receipt.transactionHash);
        return [];
      }

      return [{
        venue: 'opensea',
        side: isListing ? 'seller' : 'buyer',
        maker: offerer.toLowerCase(),
        price,
        logIndex: Number(log.logIndex),
      }];
    });
  }

  private getBlurWrapperOrders(receipt: TransactionReceipt, wrapperTokenId: string): WrapperOrder[] {
    const blurLogs = (receipt.logs as Log[]).filter((log) => log.address.toLowerCase() === BLUR_EXCHANGE_ADDRESS_L1);

    return blurLogs.flatMap((log): WrapperOrder[] => {
      let decoded: DecodeEventLogReturnType<typeof blurExchangeL1, 'OrdersMatched'>;
      try {
        decoded = decodeEventLog({
          abi: blurExchangeL1,
          data: log.data,
          topics: (log as any).topics,
        }) as DecodeEventLogReturnType<typeof blurExchangeL1, 'OrdersMatched'>;
      } catch (error) {
        Logger.warn('Could not decode Blur exchange order log', receipt.transactionHash);
        return [];
      }

      if (decoded.eventName !== 'OrdersMatched') return [];

      const order = this.findBlurWrapperOrder(decoded.args, wrapperTokenId);
      if (!order) return [];

      const paymentToken = order.paymentToken.toLowerCase();
      if (paymentToken !== ETH_ADDRESS && paymentToken !== WETH_ADDRESS_L1) return [];

      return [{
        venue: 'blur',
        side: 'seller',
        maker: decoded.args.sell.trader.toLowerCase(),
        price: BigInt(order.price.toString()),
        logIndex: Number(log.logIndex),
      }];
    });
  }

  private findBlurWrapperOrder(
    args: { sell: BlurOrder; buy: BlurOrder },
    wrapperTokenId: string,
  ): BlurOrder | null {
    const tokenId = BigInt(wrapperTokenId);
    const orders = [args.sell, args.buy];

    return orders.find((order) => (
      order.collection.toLowerCase() === EMBLEM_VAULT_WRAPPER_ADDRESS_L1 &&
      BigInt(order.tokenId.toString()) === tokenId &&
      BigInt(order.price.toString()) > BigInt(0)
    )) || null;
  }

  private includesWrapperToken(items: readonly SeaportItem[], wrapperTokenId: string): boolean {
    const tokenId = BigInt(wrapperTokenId);

    return items.some((item) => (
      Number(item.itemType) === 2 &&
      item.token.toLowerCase() === EMBLEM_VAULT_WRAPPER_ADDRESS_L1 &&
      BigInt(item.identifier.toString()) === tokenId
    ));
  }

  /** The total ETH and WETH in one side of a Seaport order. */
  private getPaymentAmount(items: readonly SeaportItem[]): bigint {
    return items.reduce((sum, item) => {
      const itemType = Number(item.itemType);
      const token = item.token.toLowerCase();
      const isNativeEth = itemType === 0;
      const isWeth = itemType === 1 && token === WETH_ADDRESS_L1;

      if (!isNativeEth && !isWeth) return sum;
      return sum + BigInt(item.amount.toString());
    }, BigInt(0));
  }

  /**
   * EtherPhunks market: listings, sales and delistings (ported from the pre-May 2026 indexer,
   * when EtherPhunks was the primary market). Runs after ethscription transfers for the same
   * transaction have been applied, so escrow deposits are already reflected in owner/prevOwner.
   *
   * The EtherPhunks contract keeps one listing per item, so any new offer replaces the previous
   * one on-chain; an offer from someone other than the escrowing owner is ignored but still
   * clears the stored listing, matching the contract.
   */
  private async processEtherPhunksMarketEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<Event[]> {
    const events: Event[] = [];
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof etherPhunksMarketL1, ContractEventName<typeof etherPhunksMarketL1>>>[];
    const venueLogs = logs.filter((log) => log.address.toLowerCase() === ETHERPHUNKS_MARKET_ADDRESS_L1);
    const txFrom = transaction.from?.toLowerCase();

    for (const log of venueLogs) {
      let decoded: DecodeEventLogReturnType<typeof etherPhunksMarketL1>;
      try {
        decoded = decodeEventLog({ abi: etherPhunksMarketL1, data: log.data, topics: log.topics });
      } catch {
        continue; // other EtherPhunks events (bids, deposits, admin) aren't tracked
      }

      const hashId = decoded.args.phunkId.toLowerCase();
      const ethscription = await this.storageSvc.checkEthscriptionExistsByHashId(hashId);
      if (!ethscription) continue;

      // Processing an old block again: the item's current listing is newer than this event
      if (await this.storageSvc.hasLaterEvent(hashId, transaction, ['native-ethscriptions', 'etherphunks-market'])) continue;

      const base = {
        txId: getLogEventId(transaction, log.logIndex, hashId),
        venue: 'etherphunks-market' as const,
        hashId,
        blockHash: transaction.blockHash,
        txIndex: transaction.transactionIndex,
        txHash: transaction.hash,
        blockNumber: Number(transaction.blockNumber),
        blockTimestamp: createdAt,
      };

      if (decoded.eventName === 'PhunkBought') {
        const { fromAddress, toAddress, value } = decoded.args;
        // Only valid listings are stored, so a sale without one isn't a real sale. Since V2_2 anyone
        // who might have deposited an item can list and sell it; only the stored seller's sale is real.
        const listing = await this.storageSvc.getListing(hashId, 'etherphunks-market');
        if (!listing || listing.listedBy?.toLowerCase() !== fromAddress.toLowerCase()) continue;

        const event: Event = {
          ...base,
          type: 'HashBought',
          from: fromAddress.toLowerCase(),
          to: toAddress.toLowerCase(),
          value: value.toString(),
        };

        if (await this.storageSvc.applyMarketListingEvent(event)) events.push(event);
      }

      if (decoded.eventName === 'PhunkNoLongerForSale') {
        if (!await this.storageSvc.getListing(hashId, 'etherphunks-market')) continue;

        if (txFrom === ethscription.prevOwner?.toLowerCase()) {
          const event: Event = {
            ...base,
            type: 'HashNoLongerForSale',
            from: txFrom,
            to: zeroAddress,
            value: '0',
          };

          if (await this.storageSvc.applyMarketListingEvent(event, true)) events.push(event);
        } else {
          await this.storageSvc.removeListing(hashId, 'etherphunks-market');
        }
      }

      // Since the V2_2 upgrade: listings are per seller, so a delisting only ends that seller's
      if (decoded.eventName === 'PhunkNoLongerForSaleByOwner') {
        const seller = decoded.args.seller.toLowerCase();
        const listing = await this.storageSvc.getListing(hashId, 'etherphunks-market');
        if (!listing || listing.listedBy?.toLowerCase() !== seller) continue;

        if (seller === ethscription.prevOwner?.toLowerCase()) {
          const event: Event = {
            ...base,
            type: 'HashNoLongerForSale',
            from: seller,
            to: zeroAddress,
            value: '0',
          };

          if (await this.storageSvc.applyMarketListingEvent(event)) events.push(event);
        } else {
          await this.storageSvc.removeListing(hashId, 'etherphunks-market');
        }
      }

      if (decoded.eventName === 'PhunkOfferedByOwner') {
        const { toAddress, minValue } = decoded.args;
        const seller = decoded.args.seller.toLowerCase();
        // Anyone who might have deposited it can list it; only the real depositor's listing counts
        const sellerIsEscrowOwner =
          (!ethscription.prevOwner || ethscription.prevOwner.toLowerCase() === seller) &&
          ethscription.owner?.toLowerCase() === ETHERPHUNKS_MARKET_ADDRESS_L1;
        if (!sellerIsEscrowOwner) {
          Logger.warn('EtherPhunks listing not created by the escrowing owner; ignored', hashId);
          continue;
        }

        const event: Event = {
          ...base,
          type: 'HashOffered',
          from: seller,
          to: toAddress.toLowerCase(),
          value: minValue.toString(),
        };
        if (await this.storageSvc.applyMarketListingEvent(event)) events.push(event);
      }

      if (decoded.eventName === 'PhunkOffered') {
        const { toAddress, minValue } = decoded.args;
        const listerIsEscrowOwner =
          (!ethscription.prevOwner || ethscription.prevOwner.toLowerCase() === txFrom) &&
          ethscription.owner?.toLowerCase() === ETHERPHUNKS_MARKET_ADDRESS_L1;

        if (!listerIsEscrowOwner) {
          Logger.warn('EtherPhunks listing not created by the escrowing owner; clearing stored listing', hashId);
          await this.storageSvc.removeListing(hashId, 'etherphunks-market');
          continue;
        }

        const event: Event = {
          ...base,
          type: 'HashOffered',
          from: txFrom,
          to: toAddress.toLowerCase(),
          value: minValue.toString(),
        };
        if (await this.storageSvc.applyMarketListingEvent(event)) events.push(event);
      }
    }

    return events;
  }

  private async processMemeScribeMarketEvents(transaction: Transaction, receipt: TransactionReceipt, createdAt: Date): Promise<Event[]> {
    if (receipt.status !== 'success') return [];
    const events: Event[] = [];
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof memescribeMarketL1, ContractEventName<typeof memescribeMarketL1>>>[];
    for (const log of [...logs].sort((a, b) => Number(a.logIndex) - Number(b.logIndex))) {
      if (log.address.toLowerCase() !== MEMESCRIBE_MARKET_ADDRESS_L1) continue;
      let decoded: DecodeEventLogReturnType<typeof memescribeMarketL1>;
      try {
        decoded = decodeEventLog({ abi: memescribeMarketL1, data: log.data, topics: log.topics });
      } catch { continue; }
      const withdrawn = decoded.eventName === 'PotentialEthscriptionWithdrawn';
      const hashId = (decoded.eventName === 'PotentialEthscriptionWithdrawn' ? decoded.args.potentialEthscriptionId : decoded.args.ethscriptionId).toLowerCase();
      if (!await this.storageSvc.checkEthscriptionExistsByHashId(hashId)) continue;
      const historical = await this.storageSvc.hasLaterEvent(hashId, transaction, ['native-ethscriptions', 'memescribe-market']);
      const ownership = await this.storageSvc.getNativeOwnershipAt(hashId, transaction, decoded.eventName === 'EthscriptionListed');
      const seller = (decoded.eventName === 'PotentialEthscriptionWithdrawn' ? decoded.args.owner : decoded.args.seller).toLowerCase();
      // The contract records potential deposits, including fake ones. Verify the actual depositor.
      const validSeller = ownership?.to?.toLowerCase() === MEMESCRIBE_MARKET_ADDRESS_L1 && ownership.from?.toLowerCase() === seller;
      if (!validSeller) {
        // Even a fake lister can overwrite this contract's single offer, invalidating a real one.
        if (!historical && !withdrawn) await this.storageSvc.removeListing(hashId, 'memescribe-market');
        continue;
      }
      if (decoded.eventName === 'PotentialEthscriptionWithdrawn') {
        if (!historical && await this.storageSvc.hasNativeTransfer(hashId, transaction.hash, MEMESCRIBE_MARKET_ADDRESS_L1, seller)) {
          await this.storageSvc.removeListing(hashId, 'memescribe-market');
        }
        continue; // The native transfer is the withdrawal event; do not duplicate it.
      }
      const base = {
        txId: getLogEventId(transaction, log.logIndex, hashId), venue: 'memescribe-market' as const,
        hashId, from: seller, blockHash: transaction.blockHash, txHash: transaction.hash,
        txIndex: transaction.transactionIndex, blockNumber: Number(transaction.blockNumber), blockTimestamp: createdAt,
      };
      let event: Event;
      if (decoded.eventName === 'EthscriptionListed') {
        event = { ...base, type: 'HashOffered', to: zeroAddress, value: decoded.args.price.toString() };
      } else if (decoded.eventName === 'EthscriptionPurchased') {
        const buyer = decoded.args.buyer.toLowerCase();
        if (!await this.storageSvc.hasNativeTransfer(hashId, transaction.hash, MEMESCRIBE_MARKET_ADDRESS_L1, buyer)) continue;
        event = { ...base, type: 'HashBought', to: buyer, value: decoded.args.price.toString() };
      } else {
        event = { ...base, type: 'HashNoLongerForSale', to: zeroAddress, value: '0' };
      }
      if (historical || await this.storageSvc.applyMarketListingEvent(event)) events.push(event);
    }
    return events;
  }

  private async processEthscriptionsMarketEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<Event[]> {
    const events: Event[] = [];
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof ethscriptionsMarketL1, ContractEventName<typeof ethscriptionsMarketL1>>>[];
    const venueLogs = logs.filter((log) => log.address.toLowerCase() === ETHSCRIPTIONS_MARKET_ADDRESS_L1);

    for (const log of venueLogs) {
      let decoded: DecodeEventLogReturnType<typeof ethscriptionsMarketL1, ContractEventName<typeof ethscriptionsMarketL1>>;
      try {
        decoded = decodeEventLog({
          abi: ethscriptionsMarketL1,
          data: log.data,
          topics: log.topics,
        });
      } catch (error) {
        Logger.warn(`Could not decode Ethscriptions.com market log`, transaction.hash);
        continue;
      }

      if (decoded.eventName !== 'EthscriptionPurchased') continue;

      const { seller, buyer, ethscriptionId, price } = decoded.args;
      const hashId = ethscriptionId.toLowerCase();
      const ethscription = await this.storageSvc.checkEthscriptionExistsByHashId(hashId);
      if (!ethscription) continue;

      events.push({
        txId: getLogEventId(transaction, log.logIndex, hashId),
        type: 'HashBought',
        venue: 'ethscriptions-market',
        hashId,
        from: seller.toLowerCase(),
        to: buyer.toLowerCase(),
        blockHash: transaction.blockHash,
        txIndex: transaction.transactionIndex,
        txHash: transaction.hash,
        blockNumber: Number(transaction.blockNumber),
        blockTimestamp: createdAt,
        value: price.toString(),
      });
    }

    return events;
  }

  private async processEtchMarketEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<Event[]> {
    const events: Event[] = [];
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof etchMarketL1, ContractEventName<typeof etchMarketL1>>>[];
    const venueLogs = logs.filter((log) => log.address.toLowerCase() === ETCH_MARKET_ADDRESS_L1);

    for (const log of venueLogs) {
      let decoded: DecodeEventLogReturnType<typeof etchMarketL1, ContractEventName<typeof etchMarketL1>>;
      try {
        decoded = decodeEventLog({
          abi: etchMarketL1,
          data: log.data,
          topics: log.topics,
        });
      } catch (error) {
        Logger.warn(`Could not decode Etch market log`, transaction.hash);
        continue;
      }

      if (decoded.eventName !== 'EthscriptionOrderExecuted') continue;

      const { seller, buyer, ethscriptionId, currency, price } = decoded.args;
      if (currency.toLowerCase() !== ETH_ADDRESS) continue;

      const hashId = ethscriptionId.toLowerCase();
      const ethscription = await this.storageSvc.checkEthscriptionExistsByHashId(hashId);
      if (!ethscription) continue;

      events.push({
        txId: getLogEventId(transaction, log.logIndex, hashId),
        type: 'HashBought',
        venue: 'etch-market',
        hashId,
        from: seller.toLowerCase(),
        to: buyer.toLowerCase(),
        blockHash: transaction.blockHash,
        txIndex: transaction.transactionIndex,
        txHash: transaction.hash,
        blockNumber: Number(transaction.blockNumber),
        blockTimestamp: createdAt,
        value: price.toString(),
      });
    }

    return events;
  }

  private async processOrdexMarketEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<Event[]> {
    const matchLogs = this.decodeOrdexMatchLogs(transaction, receipt);
    if (matchLogs.length !== 1) return [];

    const events: Event[] = [];
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof ethscriptionsTransferProxyL1, ContractEventName<typeof ethscriptionsTransferProxyL1>>>[];
    const transferLogs = logs.filter((log) => log.address.toLowerCase() === ETHSCRIPTIONS_TRANSFER_PROXY_ADDRESS_L1);

    for (const log of transferLogs) {
      let decoded: DecodeEventLogReturnType<typeof ethscriptionsTransferProxyL1, ContractEventName<typeof ethscriptionsTransferProxyL1>>;
      try {
        decoded = decodeEventLog({
          abi: ethscriptionsTransferProxyL1,
          data: log.data,
          topics: log.topics,
        });
      } catch (error) {
        Logger.warn(`Could not decode Ordex transfer proxy log`, transaction.hash);
        continue;
      }

      if (decoded.eventName !== 'InternalItemTransfer') continue;

      const { from, to, itemId } = decoded.args;
      const hashId = toHex(itemId, { size: 32 }).toLowerCase();
      const ethscription = await this.storageSvc.checkEthscriptionExistsByHashId(hashId);
      if (!ethscription) continue;

      events.push({
        txId: getLogEventId(transaction, log.logIndex, hashId),
        type: 'HashBought',
        venue: 'ordex-market',
        hashId,
        from: from.toLowerCase(),
        to: to.toLowerCase(),
        blockHash: transaction.blockHash,
        txIndex: transaction.transactionIndex,
        txHash: transaction.hash,
        blockNumber: Number(transaction.blockNumber),
        blockTimestamp: createdAt,
        value: matchLogs[0].pricePerItem.toString(),
      });
    }

    return events;
  }

  private decodeOrdexMatchLogs(
    transaction: Transaction,
    receipt: TransactionReceipt,
  ): Array<{ pricePerItem: bigint }> {
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof ordexMarketL1, ContractEventName<typeof ordexMarketL1>>>[];

    return logs.flatMap((log) => {
      if (log.address.toLowerCase() !== ORDEX_MARKET_ADDRESS_L1) return [];

      try {
        const decoded: any = decodeEventLog({
          abi: ordexMarketL1,
          data: log.data,
          topics: log.topics,
        });

        if (decoded.eventName !== 'Match') return [];

        const newLeftFill = BigInt(decoded.args.newLeftFill.toString());
        const newRightFill = BigInt(decoded.args.newRightFill.toString());
        if (newRightFill <= BigInt(0)) return [];

        return [{ pricePerItem: newLeftFill / newRightFill }];
      } catch (error) {
        Logger.warn(`Could not decode Ordex match log`, transaction.hash);
        return [];
      }
    });
  }
}
