import { Logger } from '@nestjs/common';

import { CardsController } from './cards.controller';

describe('CardsController request log', () => {
  const log = jest.spyOn(Logger, 'log').mockImplementation(() => {});
  const res = { setHeader: jest.fn(), send: jest.fn() } as any;
  const cards = new CardsController({
    generateEthscriptionCard: jest.fn(async () => 'item'),
    generateCollectionCard: jest.fn(async () => 'collection'),
  } as any);
  beforeEach(() => log.mockClear());
  afterAll(() => log.mockRestore());

  it('names the bot the site passed along, the card and its version', async () => {
    await cards.getEthscriptionCard('0xab', undefined, { 'x-preview-bot': 'meta-externalagent', 'user-agent': 'MingoMart-LinkPreview/1.0' }, res);
    await cards.getCollectionCard('birds', 'x', { 'x-preview-bot': 'twitterbot' }, res);
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      'meta-externalagent asked for item 0xab',
      'twitterbot asked for collection birds (x)',
    ]);
  });

  it('gives the user agent of direct requests, on one line and cut short', async () => {
    await cards.getCollectionCard('birds\nfake line', undefined, { 'user-agent': `curl/8\r\n${'a'.repeat(500)}` }, res);
    const line = log.mock.calls[0][0] as string;
    expect(line).toMatch(/^direct: curl\/8a+ asked for collection birdsfake line$/);
    expect(line.length).toBeLessThan(180);
  });
});
