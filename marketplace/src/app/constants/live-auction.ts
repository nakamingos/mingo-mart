import { MarketItem } from '@/models/db';

/**
 * Whether an item's auction is live: not settled, and its time hasn't run out (no end time yet:
 * waiting for its first bid). `now` in milliseconds.
 */
export function isLiveAuction(item: MarketItem, now: number = Date.now()): boolean {
  const auction = item.auction;
  return !!auction && !auction.settled && (!auction.endTime || new Date(auction.endTime).getTime() > now);
}
