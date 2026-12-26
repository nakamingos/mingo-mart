import { parseAbi } from 'viem';

/** Seaport 1.6: the contract OpenSea's listings are filled on */
export const SEAPORT_ADDRESS = '0x0000000000000068f116a894984e2db1123eb395';

/** Its fill for any single order (OpenSea's own page uses shorter ones for the simplest orders) */
export const seaportAbi = parseAbi([
  'struct OfferItem { uint8 itemType; address token; uint256 identifierOrCriteria; uint256 startAmount; uint256 endAmount; }',
  'struct ConsiderationItem { uint8 itemType; address token; uint256 identifierOrCriteria; uint256 startAmount; uint256 endAmount; address recipient; }',
  'struct OrderParameters { address offerer; address zone; OfferItem[] offer; ConsiderationItem[] consideration; uint8 orderType; uint256 startTime; uint256 endTime; bytes32 zoneHash; uint256 salt; bytes32 conduitKey; uint256 totalOriginalConsiderationItems; }',
  'struct AdvancedOrder { OrderParameters parameters; uint120 numerator; uint120 denominator; bytes signature; bytes extraData; }',
  'struct CriteriaResolver { uint256 orderIndex; uint8 side; uint256 index; uint256 identifier; bytes32[] criteriaProof; }',
  'function fulfillAdvancedOrder(AdvancedOrder advancedOrder, CriteriaResolver[] criteriaResolvers, bytes32 fulfillerConduitKey, address recipient) payable returns (bool fulfilled)',
]);

const ERC721 = 2;
const NATIVE = 0;
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;

/** What the page showed, which the order has to match */
interface ShownListing {
  contract: string;
  tokenId: string;
  seller: string;
  /** Wei */
  price: string;
}

/**
 * The order the relay got from OpenSea, ready for fulfillAdvancedOrder, and the ETH to send with it.
 * Throws unless it sells exactly the token on the page, by that seller, for that price in ETH.
 */
export function checkOpenSeaOrder(raw: any, shown: ShownListing, nowSeconds = Math.floor(Date.now() / 1000)) {
  const p = raw?.parameters;
  if (!p?.offer?.length || !p.consideration?.length || !raw.signature) throw new Error('OpenSea sent an unexpected answer');
  const same = (a: string, b: string) => String(a).toLowerCase() === b.toLowerCase();

  const [offered] = p.offer;
  const sellsThisToken = p.offer.length === 1
    && Number(offered.itemType) === ERC721
    && same(offered.token, shown.contract)
    && BigInt(offered.identifierOrCriteria) === BigInt(shown.tokenId)
    && BigInt(offered.startAmount) === BigInt(1)
    && BigInt(offered.endAmount) === BigInt(1);
  if (!sellsThisToken) throw new Error('OpenSea sent an order for something else');

  // Paid in ETH only, at a price that doesn't move
  let value = BigInt(0);
  for (const item of p.consideration) {
    const fixedEth = Number(item.itemType) === NATIVE && same(item.token, ZERO_ADDRESS) && BigInt(item.startAmount) === BigInt(item.endAmount);
    if (!fixedEth) throw new Error('This listing can only be bought on OpenSea');
    value += BigInt(item.startAmount);
  }

  if (!same(p.offerer, shown.seller) || value !== BigInt(shown.price)) throw new Error('This listing has changed. Reload the page.');
  if (Number(p.endTime) <= nowSeconds) throw new Error('This listing has ended');

  return {
    value,
    order: {
      parameters: {
        offerer: p.offerer,
        zone: p.zone,
        offer: p.offer.map(orderItem),
        consideration: p.consideration.map((item: any) => ({ ...orderItem(item), recipient: item.recipient })),
        orderType: Number(p.orderType),
        startTime: BigInt(p.startTime),
        endTime: BigInt(p.endTime),
        zoneHash: p.zoneHash,
        salt: BigInt(p.salt),
        conduitKey: p.conduitKey,
        totalOriginalConsiderationItems: BigInt(p.totalOriginalConsiderationItems),
      },
      numerator: BigInt(1),
      denominator: BigInt(1),
      signature: raw.signature,
      extraData: raw.extraData || '0x',
    },
  };
}

function orderItem(item: any) {
  return {
    itemType: Number(item.itemType),
    token: item.token,
    identifierOrCriteria: BigInt(item.identifierOrCriteria),
    startAmount: BigInt(item.startAmount),
    endAmount: BigInt(item.endAmount),
  };
}
