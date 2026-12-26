import { BadRequestException, Controller, Get, Header, NotFoundException, Param, Query, ServiceUnavailableException } from '@nestjs/common';
import { isAddress, isHash } from 'viem';

import { OpenSeaListingsService } from './opensea-listings.service';
import { OpenSeaOrder } from './opensea-listings';

@Controller('opensea')
export class OpenSeaController {

  constructor(
    private readonly openSeaSvc: OpenSeaListingsService
  ) {}

  /**
   * The signed order behind an item's OpenSea listing, for the buyer's wallet to fill on Seaport.
   * Asked from OpenSea each time, so a listing that has just ended is a 404. The site checks the
   * order against the listing it shows before asking for a signature.
   */
  @Get('order/:hashId')
  @Header('Cache-Control', 'no-store')
  async order(@Param('hashId') hashId: string, @Query('buyer') buyer: string): Promise<OpenSeaOrder> {
    if (!isHash(hashId) || !isAddress(buyer ?? '', { strict: false })) throw new BadRequestException('Invalid item or address');

    const result = await this.openSeaSvc.getOrder(hashId.toLowerCase(), buyer.toLowerCase());
    if (result === 'ended') throw new NotFoundException('This listing has ended');
    if (result === 'unavailable') throw new ServiceUnavailableException('OpenSea didn\'t answer. Try again in a minute.');
    return result;
  }
}
