import { Module } from '@nestjs/common';

import { AppConfigModule } from '@/config/config.module';
import { SharedModule } from '@/modules/shared/shared.module';

import { CardsService } from './cards.service';
import { CardCleanupService } from './card-cleanup.service';
import { CardsController } from './cards.controller';
import { ImageService } from './services/image.service';

import { StorageModule } from '@/modules/storage/storage.module';
@Module({
  controllers: [
    CardsController
  ],
  imports: [
    AppConfigModule,
    SharedModule,
    StorageModule,
  ],
  providers: [
    CardsService,
    CardCleanupService,

    ImageService,
  ],
  exports: [
    CardsService,
  ]
})
export class CardsModule {}
