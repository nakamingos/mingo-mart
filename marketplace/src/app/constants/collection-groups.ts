import { Collection } from '@/models/data.state';

/**
 * The collection groups: the items numbered under 100, 1,000, 10,000 and 100,000 (ethscription
 * numbers) in Mingo Mart's collections, each with a page like a collection's (/sub100 …), mixing
 * them. Each group includes the ones under it. The database has where each ends
 * (collection_groups) and which items are in it (collection_group_items); this is how they look.
 * Mainnet only.
 */
export interface CollectionGroupLook {
  slug: string;
  under: number;
  /** In the group's square badge (the home page's Early Inscriptions bars) */
  badge: string;
  description: string;
}

export const COLLECTION_GROUPS: readonly CollectionGroupLook[] = [
  { slug: 'sub100', under: 100, badge: '100', description: 'Items among the first 100 ethscriptions ever inscribed (numbers 0 to 99).' },
  { slug: 'sub1k', under: 1000, badge: '1k', description: 'Items among the first 1,000 ethscriptions ever inscribed (numbers 0 to 999).' },
  { slug: 'sub10k', under: 10000, badge: '10k', description: 'Items among the first 10,000 ethscriptions ever inscribed (numbers 0 to 9,999).' },
  { slug: 'sub100k', under: 100000, badge: '100k', description: 'Items among the first 100,000 ethscriptions ever inscribed (numbers 0 to 99,999).' },
];

const GROUP_SLUGS = new Set(COLLECTION_GROUPS.map((group) => group.slug));

/** Whether a slug is a collection group's (not a collection's) */
export function isGroupSlug(slug: string | null | undefined): boolean {
  return !!slug && GROUP_SLUGS.has(slug);
}

/** A group as a Collection, for its page, from what fetch_collection_groups says about it */
export function groupCollection(
  look: CollectionGroupLook,
  data: { supply: number; slugs: string[]; previews: Collection['previews'] },
  id: number,
): Collection {
  return {
    id,
    slug: look.slug,
    name: look.slug,
    singleName: `${look.slug} Ethscription`,
    pluralName: `${look.slug} Ethscriptions`,
    description: look.description,
    supply: data.supply,
    active: true,
    isMinting: false,
    mintEnabled: false,
    hasBackgrounds: false,
    hasTransparentImages: false,
    notifications: false,
    standalone: false,
    image: `/groups/${look.slug}.png`,
    // No defaultBackground: each item keeps its own collection's (null would mean transparent)
    // Ranks are per collection
    rarity: 'none',
    ignoredTraitFilters: [],
    ignoredTraitFiltersForCounts: [],
    previews: data.previews ?? [],
    group: { under: look.under, badge: look.badge, slugs: data.slugs ?? [] },
  };
}
