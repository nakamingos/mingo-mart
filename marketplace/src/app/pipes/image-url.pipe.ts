import { staticImageUrl } from '@/utils/static-image-url';
import { MarketItem } from '@/models/db';
import { Pipe, PipeTransform } from '@angular/core';

import { environment } from '@environments/environment';

@Pipe({
  standalone: true,
  name: 'imageUrlPipe'
})
export class ImageUrlPipe implements PipeTransform {

  transform(item: MarketItem): string {
    if (!item) return '';
    return staticImageUrl(environment.staticUrl, item.sha);
  }
}
