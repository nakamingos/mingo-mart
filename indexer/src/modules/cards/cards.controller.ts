import { Controller, Get, Headers, Logger, Param, Query, Res } from '@nestjs/common';
import { Response } from 'express';

import { CardsService } from './cards.service';
import { CardVariant } from './services/image.service';

/** ?for=x or ?for=xchat: X's or X chat's version of the card (the site's Pages function asks for them) */
const variantFor = (value?: string): CardVariant => (value === 'x' || value === 'xchat' ? value : 'default');

/**
 * One line per card asked for, to see which bots have cards made: the name the site's Pages
 * function passes along, or the user agent of anyone asking the relay itself. Both come from
 * outside, so only plain characters are kept.
 */
function logCardRequest(card: string, variant: CardVariant, headers: Record<string, string | undefined>) {
  const bot = headers['x-preview-bot'] || `direct: ${headers['user-agent'] || 'no user agent'}`;
  const plain = (value: string) => value.replace(/[^\x20-\x7e]/g, '').slice(0, 120);
  Logger.log(`${plain(bot)} asked for ${plain(card)}${variant === 'default' ? '' : ` (${variant})`}`, 'CardRequest');
}

@Controller('cards')
export class CardsController {

  constructor(
    private readonly cardsSvc: CardsService
  ) {}

  /**
   * Generate social share HTML for an ethscription details page
   * @param hashId The transaction hash ID
   * @returns HTML with proper meta tags
   */
  @Get('ethscription/:hashId')
  async getEthscriptionCard(
    @Param('hashId') hashId: string,
    @Query('for') variant: string,
    @Headers() headers: Record<string, string | undefined>,
    @Res() res: Response,
  ): Promise<void> {
    logCardRequest(`item ${hashId}`, variantFor(variant), headers);
    const html = await this.cardsSvc.generateEthscriptionCard(hashId, variantFor(variant));
    res.setHeader('content-type', 'text/html');
    res.setHeader('cache-control', 'public, max-age=300'); // 5 minute cache
    res.send(html);
  }

  /**
   * Generate social share HTML for a collection page
   * @param slug The collection slug
   * @returns HTML with proper meta tags
   */
  @Get('collection/:slug')
  async getCollectionCard(
    @Param('slug') slug: string,
    @Query('for') variant: string,
    @Headers() headers: Record<string, string | undefined>,
    @Res() res: Response,
  ): Promise<void> {
    logCardRequest(`collection ${slug}`, variantFor(variant), headers);
    const html = await this.cardsSvc.generateCollectionCard(slug, variantFor(variant));
    res.setHeader('content-type', 'text/html');
    res.setHeader('cache-control', 'public, max-age=300'); // 5 minute cache
    res.send(html);
  }
}
