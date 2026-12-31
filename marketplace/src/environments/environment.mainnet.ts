import { appConfig } from './app';
import { mainnetPublic } from './mainnet-public';
import { Environment } from './environment.interface';

export const environment: Environment = {
  ...appConfig,
  ...mainnetPublic,

  env: 'mainnet',
  production: true,
  chainId: 1,

  explorerUrl: 'https://etherscan.io',
  externalMarketUrl: 'https://ethscriptions.com',

  magmaRpcHttpProvider: 'https://turbo.magma-rpc.com',

  marketAddress: '0x7D5897f180fB74Fb47FaBf654FE369D2B71bbdBe'.toLowerCase(),
  marketAddressL2: '0x3Dfbc8C62d3cE0059BDaf21787EC24d5d116fe1e'.toLowerCase(),
  donationsAddress: '0x8191f333Da8fEB4De8Ec0d929b136297FDAA34de'.toLowerCase(),
  pointsAddress: '0x2Acc83930eAcbb91dE7cfB0DaBaac5Faf02450A6'.toLowerCase(),
  bridgeAddress: ''.toLowerCase(),
  bridgeAddressL2: '0x26e8fD77346b4B006C5Df61f9706581933560F12'.toLowerCase(),
  auctionHouseAddress: '0xDd5E5766c65b6446e5C58c617E53a6e9906682D4'.toLowerCase(),

  relayUrl: 'https://relay.mingomart.net',
  staticUrl: 'https://oafirqjkcmgmjononxiy.supabase.co/storage/v1/object/public',
};
