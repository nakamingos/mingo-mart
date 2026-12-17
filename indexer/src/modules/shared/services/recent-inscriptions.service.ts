import { Injectable, Logger } from '@nestjs/common';

import { AppConfigService } from '@/config/config.service';
import { StorageService } from '@/modules/storage/storage.service';

const FLOORED = 'https://api.floored.app/v1';
const ETHSCRIPTIONS_COM = 'https://api.ethscriptions.com/v2';

/** How long a fetched list is served before the next request fetches a new one */
const TTL_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;

/** As many as the home page's Inscriptions tab shows */
const COUNT = 21;

/** The site's picture formats (its MIME_TYPE_MAP) */
const IMAGE_TYPES = /^image\/(png|gif|jpe?g|webp|svg\+xml)(;|$)/i;

/** Only so much of a text fits a tile */
const MAX_TEXT = 280;

/** An ethscription outside the collections, for the home page's Inscriptions tab */
export interface RecentInscription {
  hashId: string;
  number: number | null;
  blockTimestamp: string;
  /** Who inscribed it, and who it went to */
  from: string;
  to: string;
  mimetype: string;
  /** A text ethscription's text (its start); pictures load from ethscriptions.com */
  text?: string;
}

/**
 * The newest pictures and texts inscribed outside the collections, from Floored's API (it leaves
 * out token mints), for the home page. JSON (token transfers and the like) is left out too, and
 * so is anything in the collections, which the page already has. Kept for a few minutes, so
 * visitors don't each call Floored; if a refresh fails, the last list is served.
 */
@Injectable()
export class RecentInscriptionsService {

  private list: RecentInscription[] = [];
  private fetchedAt = 0;
  private pending: Promise<RecentInscription[]> | null = null;

  constructor(
    private readonly configSvc: AppConfigService,
    private readonly storageSvc: StorageService,
  ) {}

  async getRecent(): Promise<RecentInscription[]> {
    if (!this.flooredKey || this.configSvc.chain.chainIdL1 !== 1) return [];
    if (Date.now() - this.fetchedAt < TTL_MS) return this.list;

    this.pending ??= this.refresh().finally(() => (this.pending = null));
    return this.pending;
  }

  private async refresh(): Promise<RecentInscription[]> {
    try {
      const [images, texts] = await Promise.all([
        this.fetchFloored('image', 30),
        this.fetchFloored('text', 60),
      ]);

      const pictures = images.filter((item) => IMAGE_TYPES.test(item.mimetype ?? ''));
      const plainTexts = texts.filter((item) => /^text\/plain(;|$)/i.test(item.mimetype ?? '') || !item.mimetype);
      const textById = await this.fetchTexts(plainTexts.map((item) => item.transactionHash));

      const newestFirst = [
        ...pictures.map((item) => toInscription(item)),
        ...plainTexts
          .map((item) => ({ item, text: textById.get(item.transactionHash.toLowerCase()) }))
          .filter(({ text }) => text !== undefined && isPlainText(text))
          .map(({ item, text }) => toInscription(item, text!.trim().slice(0, MAX_TEXT))),
      ].sort((a, b) => (b.number ?? 0) - (a.number ?? 0));

      // The collections' own are on the page already
      const ours = new Set(
        (await this.storageSvc.checkEthscriptionsExistsByHashIds(newestFirst.map((item) => item.hashId)) ?? [])
          .map((row) => row.hashId.toLowerCase()),
      );

      this.list = newestFirst.filter((item) => !ours.has(item.hashId)).slice(0, COUNT);
      this.fetchedAt = Date.now();
    } catch (error) {
      Logger.warn(error instanceof Error ? error.message : String(error), 'Recent inscriptions');
      // Try again on a later request, but not on every one
      this.fetchedAt = Date.now() - TTL_MS + 60_000;
    }
    return this.list;
  }

  /** The newest of a media type, token mints left out */
  private async fetchFloored(mediaType: 'image' | 'text', limit: number): Promise<FlooredEthscription[]> {
    const params = new URLSearchParams({ limit: String(limit), sort: 'newest', mediaType, excludeTokens: 'true', media: 'reference' });
    const body = await getJson(`${FLOORED}/ethscriptions?${params}`, { 'X-API-Key': this.flooredKey! });
    return Array.isArray(body?.data) ? body.data.filter((item: any) => /^0x[0-9a-f]{64}$/i.test(item?.transactionHash ?? '')) : [];
  }

  /** Texts by transaction hash (lowercase), from ethscriptions.com: Floored doesn't give them */
  private async fetchTexts(hashes: string[]): Promise<Map<string, string>> {
    const texts = new Map<string, string>();
    if (!hashes.length) return texts;

    const params = new URLSearchParams({ max_results: '100' });
    hashes.forEach((hash) => params.append('transaction_hash[]', hash));
    const body = await getJson(`${ETHSCRIPTIONS_COM}/ethscriptions?${params}`);
    for (const item of body?.result ?? []) {
      if (typeof item?.transaction_hash !== 'string' || typeof item?.b64_content !== 'string') continue;
      texts.set(item.transaction_hash.toLowerCase(), Buffer.from(item.b64_content, 'base64').toString('utf8'));
    }
    return texts;
  }

  private get flooredKey(): string | null {
    return this.configSvc.floored?.apiKey || null;
  }
}

/** The fields of Floored's ethscription (PublicEthscriptionDto) used here */
interface FlooredEthscription {
  transactionHash: string;
  ethscriptionNumber?: string | number | null;
  blockTimestamp: string;
  creator: string;
  initialOwner: string;
  mimetype?: string | null;
}

function toInscription(item: FlooredEthscription, text?: string): RecentInscription {
  const number = Number(item.ethscriptionNumber);
  return {
    hashId: item.transactionHash.toLowerCase(),
    number: Number.isFinite(number) ? number : null,
    blockTimestamp: new Date(item.blockTimestamp).toISOString(),
    from: item.creator?.toLowerCase(),
    to: item.initialOwner?.toLowerCase(),
    mimetype: item.mimetype ?? 'text/plain',
    ...(text !== undefined ? { text } : {}),
  };
}

/** Text worth showing: not empty, and not JSON (token transfers and other protocol messages) */
function isPlainText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^\{\s*"/.test(trimmed)) return false;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed === null || typeof parsed !== 'object';
  } catch {
    return true;
  }
}

async function getJson(url: string, headers?: Record<string, string>): Promise<any> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url.split('?')[0]}: HTTP ${response.status}`);
  return response.json();
}
