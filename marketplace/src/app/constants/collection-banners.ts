/**
 * Each collection's banner: the image of its posterHashId (the banner the link-preview cards use),
 * kept in public/banners/ so the site doesn't fetch it from the ethscriptions APIs. A new collection
 * (or a new banner) needs its file added there and listed here; until then the home page's banner
 * strip shows the collection's picture instead.
 */
export const COLLECTION_BANNERS: Readonly<Record<string, string>> = {
  'nakamingos': '/banners/nakamingos.png',
  'misprint-mingos': '/banners/misprint-mingos.gif',
  'call-data-comrades': '/banners/call-data-comrades.png',
  'comrades-of-the-dead': '/banners/comrades-of-the-dead.png',
  'nml-death-certificates': '/banners/nml-death-certificates.png',
  '24px': '/banners/24px.png',
  'letterpunks': '/banners/letterpunks.png',
  'ethereum-punks': '/banners/ethereum-punks.jpg',
  'moonbirds': '/banners/moonbirds.png',
  'scribed-bricks': '/banners/scribed-bricks.png',
  // One pixel, stretched to fill the tile
  'darknezz': '/banners/darknezz.png',
};
