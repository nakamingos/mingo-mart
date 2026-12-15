# Ideas for later

Things we've talked about and decided not to build yet. Nothing here is planned; it's a list to
come back to.

## Withdraw, then auction or transfer

Today the item page only shows **Send to auction** and **Transfer** while the item is in the
owner's wallet. For an item that's in escrow (listed or not), the owner has to withdraw it first,
then come back.

**Idea:** show both actions to the depositor and run them as two steps: withdraw from escrow
(`withdrawHash`), then the auction deposit or transfer. One notification card and one wallet
prompt at a time, the way the leftover-deposit clean-up already works
(`clearStaleDeposit` in the item actions). The form should say up front that it withdraws the item
first and cancels its listing.

**Things to handle:**
- On mainnet, the ownership check before sending compares our data with the Ethscriptions API. Right
  after the withdraw, our data still says the market holds the item, so the flow has to re-check the
  item once the withdraw lands.
- The market won't release a deposit until 5 blocks after it was made, so right after a listing the
  withdraw step has to wait out the cooldown first.

**Already in the code:** the depositor sees **Send to auction**, **Transfer** and (for other markets'
escrow) **Sell on Mingo Mart** greyed out, each saying "Withdraw it from … first".

## Wallet activity on the Owned page

A feed of one wallet's activity (what it bought, sold, listed, transferred) on its Owned page
(`/curated/<collection>/market/owned?address=…`), above the grid.

The site had one: `UserActivityComponent` (`app/components/user-activity/`). It was commented out,
then taken off the page in Aug 2025 when the market header replaced that section (`5708be2`). The
component is still in the code, unused, so bringing it back starts there.

**Things to handle:**
- Show a bundle's events (several items in one Emblem vault) together, like Recent Activity does
  (`groupActivity` in `app/components/recent-activity/activity-groups.ts`).
- Check its queries against today's events table (off-chain OpenSea events, venues) before reusing
  them.

## Clean up the poster's grain

`marketplace/public/poster.png` (the site's link preview image, 1774×887) has a faint noise texture
over its pink background that isn't meant to be there. Because of it the file is 1.2 MB, and the
indexer's PNG optimizer takes about 7 seconds on any card that contains it, for an 8% saving.

**Already in the code:**
- A copy at `indexer/src/_static/poster.png` fills the collection card above the bar when a
  collection's banner is a placeholder (Darknezz's is one pixel). Those cards skip the optimizer, so
  they come out around 430 KB.

**Things to handle:**
- Replace both copies with a clean, flat version, then optimize poster cards again in
  `ImageService.generateCollectionSocialImage`.

## Check that withdrawing from other markets ends the listing

The item page no longer offers **Delist from EtherPhunks/Floored**, only **Withdraw**, which
nudges sellers to list on Mingo Mart afterwards. We expect both markets' withdraw functions
(`withdrawPhunk`, `withdrawHash` and their batch versions) to cancel the seller's listing too, but
haven't checked it: `scripts/fork-test-venue-escrows.ts` always delists before withdrawing.

**Idea:** add a case to that fork test that withdraws a listed item and reads the listing back. If
a listing survives the withdraw, it could come back to life when the seller deposits the item
into that market again.

## Buy OpenSea listings from Mingo Mart

For Sale shows OpenSea listings of Emblem-wrapped items, and their item page has **Buy on OpenSea**,
which opens the item there. Buying them on Mingo Mart instead was discussed and put off.

**How it would work:** OpenSea listings are signed Seaport orders kept by OpenSea. The relay, which
already has an OpenSea API key for the listing poll, would get an endpoint that asks OpenSea's
fulfillment API for the transaction filling a listing for the buyer's wallet. The buyer's wallet
sends it to Seaport at the listed price (OpenSea's fee comes out of the seller's side). The
indexer already records these sales, and the poll drops the listing within 5 minutes.

**Things to handle:**
- The buyer gets the Emblem wrapper (the vault token), not the ethscription, as on OpenSea; it's
  unwrapped on Emblem's site (the item page links there).
- Our copy of the listings is up to 5 minutes old: check with OpenSea right before buying, and say
  clearly when a listing is gone.
- One listing per transaction. Buying several, or mixing them with our listings, needs the
  sweep/aggregator contract.
- Test on a mainnet fork, then with one real purchase.

## A longer Top Sales row

Top Sales shows a collection's top 10: across the row on desktop, scrolling sideways on phones.
Showing more (say the top 25) in a row that scrolls at every size, like Recent Activity, was
discussed and put off.

**For:** it would match Recent Activity, and show what ordinary items sell for, not just the
specials. The database cost hardly changes (the top sales come from the index either way).

**Things to handle:**
- The row would no longer end flush with the grids above and below; its last card is cut off at
  the edge, as in Recent Activity (which also shows there's more).
- Mouse users can't easily scroll sideways (the scrollbar is hidden, as in Recent Activity): small
  arrow buttons at the ends would help both rows.
- Keep hiding it below 10 sales; show up to 25 above that. Maybe call it "Top 25 Sales".

## Move the site to mingomart.net

The user bought mingomart.net (registered at Porkbun, still on Porkbun's nameservers). The plan:
mingomart.net becomes the site's address, and mingomart.nakamingos.io and www.mingomart.net
redirect there (301, same path and query). The relay stays at relay.mingomart.nakamingos.io.

**Ready:** the code changes are saved in `supabase/remote_backup/2026-12-14-mingomart-net-domain.patch`
(git-ignored; apply with `git apply`). They add the redirect to the Pages function, point the
preview tags, share cards and bot links at mingomart.net, and let the relay accept the new and old
addresses (built in, so no `.env.server` copy is needed). The indexer tests pass with them. Push only
once https://mingomart.net serves the site, or the redirect sends everyone to a dead address.

**Blocked:** the Cloudflare account owes eight $25 invoices (a Pro plan, Jun 2024 to Mar 2025,
never paid), so it can't add anything, and Cloudflare won't void them. mingomart.net sits there as
a pending domain, which does nothing and should expire by itself. Either:
- pay the $200, then: switch Porkbun to Cloudflare's nameservers, add mingomart.net and www as
  custom domains on the mingomart Pages project, push; or
- add mingomart.net to a new Cloudflare account with a new Pages project from the same repo (same
  build settings; production branch development, root `marketplace`, output `dist/pages`,
  `BUILD_OUT_DIR=dist/pages yarn build:mainnet`, NODE_VERSION=26, SKIP_DEPENDENCY_INSTALL=1, watch
  `marketplace/*`). The old project keeps serving the old address, and the redirect in the code
  sends it on. Builds run twice per push; previews there aren't behind Access.
- If Reown limits which domains can connect wallets, add mingomart.net there.

## Floor change on the home page

The home page's collections table has a second line under each floor, and its heatmap a
percentage on each tile, for how the floor moved over the range (24H, 7D, 30D, ALL), as in the
template. Both show "—" for now: we don't keep past floors, so there's nothing to compare with.

**Idea:** save each collection's floor once a day (a small table, written by a daily indexer job,
like the rarity job), and compare today's floor with the one from the start of the range. The
heatmap's tiles could then turn green or red with it, as in the template.

**Things to handle:**
- The floor is worked out like the For Sale grid's (fetch_home already does this in SQL), so the
  job can reuse that.
- Nothing to show until the table has a range's worth of days.
