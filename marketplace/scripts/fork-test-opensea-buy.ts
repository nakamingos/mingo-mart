/**
 * Mainnet-fork test for buying a wrapped item's OpenSea listing the way the site does: the relay's
 * order, the site's own check (src/app/utils/opensea-order.ts), then Seaport. Nothing touches
 * mainnet: it needs an Anvil fork, and the buyer is an impersonated, funded test address.
 *
 *   anvil --fork-url <mainnet RPC> --port 8546
 *   npx esbuild scripts/fork-test-opensea-buy.ts --bundle --platform=node --format=esm --outfile=/tmp/fork-os.mjs
 *   node /tmp/fork-os.mjs <relay URL> <hashId> <wrapper token id> <seller> <price in wei>
 */
import { createPublicClient, createTestClient, encodeFunctionData, erc721Abi, http, parseEther, type Hex } from 'viem';
import { mainnet } from 'viem/chains';
import { checkOpenSeaOrder, seaportAbi, SEAPORT_ADDRESS } from '../src/app/utils/opensea-order';

const RPC = 'http://127.0.0.1:8546';
const WRAPPER = '0x8c3c0274c33f263f0a55d129cfc8eaa3667a9e8b' as Hex;
const [relay, hashId, tokenId, seller, price] = process.argv.slice(2);
const buyer = '0x00000000000000000000000000000000b0b0b0b0' as Hex;
const pub = createPublicClient({ chain: mainnet, transport: http(RPC) });
const test = createTestClient({ chain: mainnet, mode: 'anvil', transport: http(RPC) });
const check = (ok: boolean, what: string) => { console.log(ok ? 'ok:' : 'FAIL:', what); if (!ok) process.exitCode = 1; };

const response = await fetch(`${relay}/opensea/order/${hashId}?buyer=${buyer}`);
if (!response.ok) throw new Error(`relay: ${response.status} ${await response.text()}`);
const shown = { contract: WRAPPER, tokenId, seller, price };
const { order, value } = checkOpenSeaOrder(await response.json(), shown);
check(value === BigInt(price), `pays the listed price (${value} wei)`);

await test.setBalance({ address: buyer, value: parseEther('100') });
await test.impersonateAccount({ address: buyer });
const holder = () => pub.readContract({ address: WRAPPER, abi: erc721Abi, functionName: 'ownerOf', args: [BigInt(tokenId)] });
check((await holder()).toLowerCase() === seller.toLowerCase(), 'the seller holds the wrapper before');

const args = [order, [], `0x${'0'.repeat(64)}`, buyer] as any;
const call = { address: SEAPORT_ADDRESS, abi: seaportAbi, functionName: 'fulfillAdvancedOrder', args, account: buyer } as any;
check(await pub.simulateContract({ ...call, value: value - 1n }).then(() => false, () => true), 'one wei too little is refused');

const paidBefore = await pub.getBalance({ address: seller as Hex });
const simulated = await pub.simulateContract({ ...call, value });
check(simulated.result === true, 'the simulation the site runs first passes');
const data = encodeFunctionData({ abi: seaportAbi, functionName: 'fulfillAdvancedOrder', args });
const hash = await test.request({ method: 'eth_sendTransaction', params: [{ from: buyer, to: SEAPORT_ADDRESS, data, value: `0x${value.toString(16)}` }] } as any);
const receipt = await pub.waitForTransactionReceipt({ hash: hash as Hex });
check(receipt.status === 'success', `filled (${receipt.gasUsed} gas)`);
check((await holder()).toLowerCase() === buyer, 'the buyer holds the wrapper after');
console.log('seller received', (await pub.getBalance({ address: seller as Hex })) - paidBefore, 'of', value);
check(await pub.simulateContract({ ...call, value }).then(() => false, () => true), 'it can\'t be bought twice');
