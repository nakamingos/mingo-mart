import { Controller, Get, Header, NotFoundException, Param } from '@nestjs/common';

import { DataService } from '@/modules/shared/services/data.service';

@Controller()
export class AppController {

  /** Ethereum Phunks' inscription hashes by number, once Floored has answered (they never change) */
  private phunks = new Map<number, string>();

  constructor(private readonly dataSvc: DataService) {}

  /**
   * An Ethereum Punk's matching Ethereum Phunk (the same number, facing left): its inscription
   * hash, for the site's link to it on EtherPhunks. From Floored's API (the key stays here).
   */
  @Get('phunk/:number')
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  async phunk(@Param('number') param: string): Promise<{ hashId: string }> {
    const number = Number(param);
    if (!/^\d{1,4}$/.test(param) || number > 9999) throw new NotFoundException();

    let hashId = this.phunks.get(number);
    if (!hashId) {
      hashId = await this.dataSvc.getFlooredCollectionItemHash('ethereum-phunks', number);
      if (!hashId) throw new NotFoundException();
      this.phunks.set(number, hashId);
    }
    return { hashId };
  }
}
