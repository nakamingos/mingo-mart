import * as db from '@/modules/storage/models/db';
import {
  bestListingsByItem,
  historicOfferedEvents,
  HistoricListing,
  isNewOffer,
  parseHistoricListing,
  diffListings,
  offeredEvent,
  parseFulfillment,
  SEAPORT_ADDRESS,
  OpenSeaListing,
  parseOpenSeaListing,
  WrapState,
  withdrawnEvent,
} from './opensea-listings';
import { OpenSeaListingsService } from './opensea-listings.service';

const WRAPPER = '0x8c3c0274c33f263f0a55d129cfc8eaa3667a9e8b';
const SELLER = '0x000000000000000000000000000000000000000a';
const OTHER = '0x000000000000000000000000000000000000000b';
const VAULT = '0x000000000000000000000000000000000000000c';
const NOW = 1_800_000_000;

const listing = (over: Partial<OpenSeaListing> = {}): OpenSeaListing => ({
  orderHash: '0xorder1',
  contract: WRAPPER,
  tokenId: '111',
  maker: SELLER,
  price: BigInt(1000),
  createdAt: new Date((NOW - 3600) * 1000),
  startTime: NOW - 3600,
  endTime: NOW + 86_400,
  ...over,
});

const wrap = (over: Partial<WrapState> = {}): WrapState => ({
  hashId: '0xitem1',
  wrapperTokenId: '111',
  vaultAddress: VAULT,
  wrappedOwner: SELLER,
  owner: VAULT,
  ...over,
});

const stored = (over: Partial<db.Listing> = {}): db.Listing => ({
  hashId: '0xitem1',
  venue: 'opensea',
  createdAt: new Date((NOW - 7200) * 1000),
  listed: true,
  toAddress: '0x0000000000000000000000000000000000000000',
  listedBy: SELLER,
  txHash: '0xorder1',
  minValue: '1000' as any,
  ...over,
});

describe('parseOpenSeaListing', () => {
  const raw = {
    order_hash: '0xABC',
    chain: 'ethereum',
    status: 'ACTIVE',
    remaining_quantity: 1,
    order_created_at: NOW,
    asset: { contract: WRAPPER.toUpperCase().replace('0X', '0x'), identifier: '111' },
    price: { current: { currency: 'ETH', decimals: 18, value: '469000000000000' } },
    protocol_data: { parameters: { offerer: SELLER.toUpperCase().replace('0X', '0x'), startTime: String(NOW), endTime: String(NOW + 60) } },
  };

  it('reads an active ETH listing', () => {
    expect(parseOpenSeaListing(raw)).toEqual({
      orderHash: '0xabc',
      contract: WRAPPER,
      tokenId: '111',
      maker: SELLER,
      price: BigInt('469000000000000'),
      createdAt: new Date(NOW * 1000),
      startTime: NOW,
      endTime: NOW + 60,
    });
  });

  it('skips listings that are not active ETH listings', () => {
    expect(parseOpenSeaListing({ ...raw, status: 'CANCELLED' })).toBeNull();
    expect(parseOpenSeaListing({ ...raw, price: { current: { currency: 'WETH', decimals: 18, value: '1' } } })).toBeNull();
    expect(parseOpenSeaListing({ ...raw, remaining_quantity: 0 })).toBeNull();
    expect(parseOpenSeaListing({ ...raw, chain: 'base' })).toBeNull();
  });
});

describe('bestListingsByItem', () => {
  it('keeps the cheapest listing per item', () => {
    const best = bestListingsByItem(
      [listing({ orderHash: '0xa', price: BigInt(900) }), listing({ orderHash: '0xb', price: BigInt(800) })],
      [wrap()], WRAPPER, NOW,
    );
    expect(best.get('0xitem1')?.listing.orderHash).toBe('0xb');
  });

  it('gives a bundle listing to every item in the vault', () => {
    const best = bestListingsByItem([listing()], [wrap(), wrap({ hashId: '0xitem2' })], WRAPPER, NOW);
    expect([...best.keys()].sort()).toEqual(['0xitem1', '0xitem2']);
    expect(best.get('0xitem2')?.listing.orderHash).toBe('0xorder1');
  });

  it('ignores listings by anyone but the wrapper holder', () => {
    expect(bestListingsByItem([listing({ maker: OTHER })], [wrap()], WRAPPER, NOW).size).toBe(0);
  });

  it('ignores items that left their vault, and items that are not ours', () => {
    expect(bestListingsByItem([listing()], [wrap({ owner: OTHER })], WRAPPER, NOW).size).toBe(0);
    expect(bestListingsByItem([listing({ tokenId: '999' })], [wrap()], WRAPPER, NOW).size).toBe(0);
  });

  it('ignores expired and not-yet-started listings', () => {
    expect(bestListingsByItem([listing({ endTime: NOW - 1 })], [wrap()], WRAPPER, NOW).size).toBe(0);
    expect(bestListingsByItem([listing({ startTime: NOW + 60 })], [wrap()], WRAPPER, NOW).size).toBe(0);
  });
});

describe('diffListings', () => {
  const bestOf = (l: OpenSeaListing) => bestListingsByItem([l], [wrap()], WRAPPER, NOW);

  it('finds new listings', () => {
    expect(diffListings(bestOf(listing()), []).added).toHaveLength(1);
  });

  it('finds price and seller changes', () => {
    const priceChange = diffListings(bestOf(listing({ orderHash: '0xorder2', price: BigInt(500) })), [stored()]);
    expect(priceChange.changed).toEqual([expect.objectContaining({ sellerChanged: false })]);

    const sellerChange = diffListings(
      bestListingsByItem([listing({ maker: OTHER })], [wrap({ wrappedOwner: OTHER })], WRAPPER, NOW),
      [stored()],
    );
    expect(sellerChange.changed).toEqual([expect.objectContaining({ sellerChanged: true })]);
  });

  it('treats the same seller and price under a new order as a relisting, not a change', () => {
    const diff = diffListings(bestOf(listing({ orderHash: '0xorder2' })), [stored()]);
    expect(diff.changed).toHaveLength(0);
    expect(diff.relisted).toHaveLength(1);
  });

  it('changes nothing when nothing changed', () => {
    const diff = diffListings(bestOf(listing()), [stored()]);
    expect([diff.added, diff.changed, diff.relisted, diff.removed].flat()).toHaveLength(0);
  });

  it('finds listings that ended', () => {
    expect(diffListings(new Map(), [stored()]).removed).toHaveLength(1);
  });
});

describe('events', () => {
  it('builds an off-chain "Offered" timed at the listing', () => {
    const [item] = bestListingsByItem([listing()], [wrap()], WRAPPER, NOW).values();
    expect(offeredEvent(item)).toEqual(expect.objectContaining({
      txId: 'opensea-0xorder1-0xitem1',
      type: 'HashOffered',
      venue: 'opensea',
      hashId: '0xitem1',
      from: SELLER,
      blockNumber: null,
      txHash: '0xorder1',
      value: '1000',
      blockTimestamp: new Date((NOW - 3600) * 1000),
    }));
  });

  it('builds an "Offer Withdrawn" with its own id', () => {
    const at = new Date(NOW * 1000);
    expect(withdrawnEvent(stored(), at)).toEqual(expect.objectContaining({
      txId: 'opensea-0xorder1-0xitem1-withdrawn',
      type: 'HashNoLongerForSale',
      blockTimestamp: at,
      value: null,
    }));
  });
});

describe('history', () => {
  const past = (over: Partial<HistoricListing> = {}): HistoricListing => ({
    orderHash: '0xa', contract: WRAPPER, tokenId: '111', maker: SELLER, price: BigInt(1000),
    createdAt: new Date(NOW * 1000), ...over,
  });
  const at = (seconds: number) => new Date((NOW + seconds) * 1000);

  it('reads a public ETH listing event', () => {
    expect(parseHistoricListing({
      event_type: 'order', order_type: 'listing', chain: 'ethereum', is_private_listing: false, quantity: 1,
      order_hash: '0xABC', maker: SELLER, start_date: NOW,
      asset: { contract: WRAPPER, identifier: '111' },
      payment: { quantity: '5', token_address: '0x0000000000000000000000000000000000000000', decimals: 18 },
    })).toEqual(past({ orderHash: '0xabc', price: BigInt(5) }));
    expect(parseHistoricListing({ event_type: 'order', order_type: 'offer' })).toBeNull();
  });

  it('skips relists at the same price and quick price changes, keeps new sellers and later prices', () => {
    const events = historicOfferedEvents([
      past({ orderHash: '0x1', createdAt: at(0) }),
      past({ orderHash: '0x2', createdAt: at(600) }),                         // same price again
      past({ orderHash: '0x3', createdAt: at(1200), price: BigInt(900) }),    // price change within the hour
      past({ orderHash: '0x4', createdAt: at(7200), price: BigInt(800) }),    // later price change
      past({ orderHash: '0x5', createdAt: at(7300), maker: OTHER }),          // new seller
    ], [{ hashId: '0xitem1', wrapperTokenId: '111' }], WRAPPER);
    expect(events.map((e) => e.txHash)).toEqual(['0x1', '0x4', '0x5']);
  });

  it('gives a bundle listing to every item, with an id each', () => {
    const events = historicOfferedEvents([past()], [
      { hashId: '0xitem1', wrapperTokenId: '111' },
      { hashId: '0xitem2', wrapperTokenId: '111' },
    ], WRAPPER);
    expect(events.map((e) => e.txId)).toEqual(['opensea-0xa-0xitem1', 'opensea-0xa-0xitem2']);
  });

  it('treats the same seller and price as the same offer', () => {
    const last = { from: SELLER, value: '1000', blockTimestamp: at(0) };
    expect(isNewOffer(last, SELLER, BigInt(1000), at(99_999))).toBe(false);
    expect(isNewOffer(last, OTHER, BigInt(1000), at(1))).toBe(true);
    expect(isNewOffer(null, SELLER, BigInt(1000), at(0))).toBe(true);
  });
});

describe('parseFulfillment', () => {
  const parameters = { offerer: SELLER };
  const answer = (transaction = {}, orders: any[] = [{ parameters, signature: '0xab' }]) =>
    ({ fulfillment_data: { transaction: { chain: 1, to: SEAPORT_ADDRESS, input_data: { parameters: {} }, ...transaction }, orders } });

  it('takes the order, with the extra data of orders that need it', () => {
    expect(parseFulfillment(answer())).toEqual({ parameters, signature: '0xab', extraData: '0x' });
    expect(parseFulfillment(answer({ input_data: { advancedOrder: { extraData: '0x1234' } } }))?.extraData).toBe('0x1234');
  });

  it('refuses other contracts, chains and answers', () => {
    expect(parseFulfillment(answer({ to: OTHER }))).toBeNull();
    expect(parseFulfillment(answer({ chain: 137 }))).toBeNull();
    expect(parseFulfillment(answer({}, []))).toBeNull();
    expect(parseFulfillment({ errors: ['no'] })).toBeNull();
  });
});

describe('OpenSeaListingsService.getOrder', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  const setup = (saved: object | null, status = 200, body: object = {}, chainIdL1 = 1) => {
    const fetchMock = jest.fn(async (_url: string, _init: any) => ({ ok: status === 200, status, json: async () => body, text: async () => '' }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const service = new OpenSeaListingsService(
      { chain: { chainIdL1 }, features: {}, opensea: { apiKey: 'key' } } as any,
      { getListing: async () => saved } as any,
      {} as any,
    );
    return { service, fetchMock };
  };
  const saved = { txHash: '0xorder' };
  const fulfillment = { fulfillment_data: { transaction: { chain: 1, to: SEAPORT_ADDRESS }, orders: [{ parameters: {}, signature: '0xab' }] } };

  it('asks OpenSea for the saved listing\'s order, for that buyer', async () => {
    const { service, fetchMock } = setup(saved, 200, fulfillment);
    expect(await service.getOrder('0xitem', OTHER)).toEqual({ parameters: {}, signature: '0xab', extraData: '0x' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      listing: { hash: '0xorder', chain: 'ethereum', protocol_address: SEAPORT_ADDRESS },
      fulfiller: { address: OTHER },
    });
  });

  it('doesn\'t ask OpenSea about items without a saved listing, or off mainnet', async () => {
    const none = setup(null);
    expect(await none.service.getOrder('0xitem', OTHER)).toBe('ended');
    expect(none.fetchMock).not.toHaveBeenCalled();
    const sepolia = setup(saved, 200, fulfillment, 11155111);
    expect(await sepolia.service.getOrder('0xitem', OTHER)).toBe('unavailable');
    expect(sepolia.fetchMock).not.toHaveBeenCalled();
  });

  it('tells a listing that ended from OpenSea not answering', async () => {
    expect(await setup(saved, 400).service.getOrder('0xitem', OTHER)).toBe('ended');
    for (const status of [401, 429, 500]) expect(await setup(saved, status).service.getOrder('0xitem', OTHER)).toBe('unavailable');
    expect(await setup(saved, 200, {}).service.getOrder('0xitem', OTHER)).toBe('unavailable');
  });
});

describe('OpenSeaListingsService.sync', () => {
  afterEach(() => jest.restoreAllMocks());

  function setup(initial: db.Listing | null, active?: OpenSeaListing[]) {
    jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
    let saved = initial;
    const events = new Map<string, db.Event>();
    const apply = jest.fn(async (_hashId, expectedOrder, next, event: db.Event | null) => {
      if ((saved?.txHash ?? null) !== expectedOrder) return false;
      saved = next ? stored(next) : null;
      if (event) events.set(event.txId, event);
      return true;
    });
    const readContract = jest.fn(async () => SELLER);
    const service = new OpenSeaListingsService(
      { opensea: { apiKey: 'key' } } as any, {
        getActiveWraps: async () => [wrap()],
        getListingsByVenue: async () => saved ? [saved] : [],
        getLatestEvent: async () => null,
        applyOpenSeaListingChange: apply,
      } as any, { publicClientL1: { readContract } } as any,
    );
    if (active) jest.spyOn(service as any, 'fetchActiveListings').mockResolvedValue(active);
    return { service, apply, events, saved: () => saved, readContract };
  }

  const emptyPage = () => Response.json({ listings: [], next: null });

  it('removes the final listing and saves its activity once after two complete empty snapshots', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => emptyPage());
    const { service, apply, events, saved } = setup(stored());

    await service.sync();
    expect(saved()?.txHash).toBe('0xorder1');
    expect(apply).not.toHaveBeenCalled();

    await service.sync();
    await service.sync();
    expect(saved()).toBeNull();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith('0xitem1', '0xorder1', null, expect.objectContaining({
      type: 'HashNoLongerForSale',
    }));
    expect(events.size).toBe(1);
  });

  it.each(['timeout', 'missing listings', 'malformed cursor', 'failed continuation'])(
    'requires two fresh complete snapshots after %s',
    async (failure) => {
      const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => emptyPage());
      const { service, apply, saved } = setup(stored());
      await service.sync();

      switch (failure) {
        case 'timeout':
          fetch.mockRejectedValueOnce(new DOMException('Request timed out', 'TimeoutError'));
          break;
        case 'missing listings':
          fetch.mockResolvedValueOnce(Response.json({}));
          break;
        case 'malformed cursor':
          fetch.mockResolvedValueOnce(Response.json({ listings: [], next: {} }));
          break;
        case 'failed continuation':
          fetch.mockResolvedValueOnce(Response.json({ listings: [], next: 'page-two' }))
            .mockResolvedValueOnce(new Response(null, { status: 503 }));
          break;
      }

      await service.sync();
      expect(saved()?.txHash).toBe('0xorder1');
      await service.sync();
      expect(apply).not.toHaveBeenCalled();

      await service.sync();
      expect(saved()).toBeNull();
      expect(apply).toHaveBeenCalledTimes(1);
    },
  );

  it('starts confirmation over after the feed returns a listing again', async () => {
    const { service, apply, saved } = setup(stored());
    jest.spyOn(service as any, 'fetchActiveListings')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([listing()])
      .mockResolvedValue([]);

    await service.sync();
    await service.sync();
    await service.sync();
    expect(saved()?.txHash).toBe('0xorder1');
    expect(apply).not.toHaveBeenCalled();

    await service.sync();
    expect(saved()).toBeNull();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('retries the same new offer when writing its history fails', async () => {
    const { service, apply, events, saved } = setup(null, [listing()]);
    apply.mockRejectedValueOnce(new Error('write failed'));
    await service.sync();
    expect(saved()).toBeNull();
    expect(events.size).toBe(0);

    await service.sync();
    await service.sync();
    expect(apply.mock.calls[0]).toEqual(apply.mock.calls[1]);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(saved()?.txHash).toBe('0xorder1');
    expect([...events.values()]).toMatchObject([{ type: 'HashOffered' }]);
  });

  it('keeps the expired listing until the withdrawal can be recorded', async () => {
    // Keep another order in the feed so this tests a removal from a complete, nonempty page.
    const { service, apply, events, saved } = setup(stored(), [listing({ tokenId: '222', orderHash: '0xother' })]);
    apply.mockRejectedValueOnce(new Error('write failed'));
    await service.sync();
    expect(saved()?.txHash).toBe('0xorder1');
    expect(events.size).toBe(0);

    await service.sync();
    await service.sync();
    expect(apply.mock.calls[0]).toEqual(apply.mock.calls[1]);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(saved()).toBeNull();
    expect([...events.values()]).toMatchObject([{ type: 'HashNoLongerForSale' }]);
  });

  it('keeps the listing if the holder check fails, then retries the withdrawal', async () => {
    const { service, apply, readContract, saved } = setup(stored(), [listing({ tokenId: '222', orderHash: '0xother' })]);
    readContract.mockRejectedValueOnce(new Error('RPC unavailable'));
    await service.sync();
    expect(apply).not.toHaveBeenCalled();
    expect(saved()?.txHash).toBe('0xorder1');

    await service.sync();
    expect(apply).toHaveBeenCalledWith('0xitem1', '0xorder1', null, expect.objectContaining({ type: 'HashNoLongerForSale' }));
  });

  it('updates a same-price relisting with its original listing time and no history event', async () => {
    const initial = stored();
    const { service, apply, events, saved } = setup(initial, [listing({ orderHash: '0xreplacement' })]);
    await service.sync();
    expect(apply).toHaveBeenCalledWith('0xitem1', '0xorder1', expect.objectContaining({
      txHash: '0xreplacement', createdAt: initial.createdAt,
    }), null);
    expect(saved()?.txHash).toBe('0xreplacement');
    expect(events.size).toBe(0);
  });
});
