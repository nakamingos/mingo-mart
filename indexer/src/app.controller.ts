import { Controller, Get, Header, NotFoundException, Param } from '@nestjs/common';

import { DataService } from '@/modules/shared/services/data.service';
import { RecentInscription, RecentInscriptionsService } from '@/modules/shared/services/recent-inscriptions.service';

@Controller()
export class AppController {

  /** Ethereum Phunks' inscription hashes by number, once Floored has answered (they never change) */
  private phunks = new Map<number, string>();

  constructor(
    private readonly dataSvc: DataService,
    private readonly recentInscriptionsSvc: RecentInscriptionsService,
  ) {}

  /** The newest pictures and texts inscribed outside the collections, for the home page */
  @Get('inscriptions/recent')
  @Header('Cache-Control', 'public, max-age=60')
  async recentInscriptions(): Promise<RecentInscription[]> {
    return this.recentInscriptionsSvc.getRecent();
  }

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
