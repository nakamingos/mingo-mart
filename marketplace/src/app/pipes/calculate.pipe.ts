import { Pipe, PipeTransform } from '@angular/core';

import { formatEther } from 'viem';

import { Calcs } from '@/models/pipes';
import { MarketItem } from '@/models/db';

@Pipe({
  standalone: true,
  name: 'calc'
})

export class CalcPipe implements PipeTransform {

  transform(value: MarketItem[] | any[], type: Calcs): number {

    // console.log(value, type)
    if (!value?.length) return 0;
    if (!type) return 0;
    // console.log(value)

    if (type === 'lowestListingPrice') {
      // A bundle's price is for all its items, so bundles don't count
      const single = value.filter((item) => item.listing || (item.externalListing?.bundleSize ?? 1) <= 1);
      if (!single.length) return 0;
      let val = Math.min(...single.map((item) => Number(formatEther(BigInt((item.listing ?? item.externalListing)!.minValue!)))));
      return val;
    }

    if (type === 'averageBidPrice') {
      let val = value.reduce((sum, obj) => sum + Number(formatEther(BigInt(obj.bid!.value!))), 0) / value.length;
      return val;
    }

    if (type === 'averageYearBidPrice') {
      let val = value.filter((res, i) => i < 366).reduce((sum, obj) => sum + Number(formatEther(BigInt(obj.bid!.value!))), 0) / value.length;
      return val;
    }

    if (type === 'totalBidsValue') {
      let val = value.reduce((sum, obj) => sum + Number(formatEther(BigInt(obj.bid!.value!))), 0);
      return val;
    }

    if (type === 'totalListingsValue') {
      let val = value.reduce((sum, obj) => sum + Number(formatEther(BigInt((obj.listing ?? obj.externalListing)!.minValue!))), 0);
      return val;
    }

    return 0;
  }
}
