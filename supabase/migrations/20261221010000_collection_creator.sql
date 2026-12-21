-- A collection's creator: one wallet, shown after the collection's size on its page ("by …", linking
-- to its wallet page). Separate from adminAddress, which grants admin rights.
ALTER TABLE collections ADD COLUMN IF NOT EXISTS "creatorAddress" text;
ALTER TABLE collections_sepolia ADD COLUMN IF NOT EXISTS "creatorAddress" text;

COMMENT ON COLUMN collections."creatorAddress" IS 'The creator''s wallet (lowercase), shown on the collection page; not an admin right';
COMMENT ON COLUMN collections_sepolia."creatorAddress" IS 'The creator''s wallet (lowercase), shown on the collection page; not an admin right';

-- The creators, from their ENS names (resolved 2026-12-21): nomorelabs.eth, nakamingos.eth,
-- mchexley.eth, tigerchops.eth, middlemarch.eth. Darknezz (alperaym.eth) has no address yet.
UPDATE collections SET "creatorAddress" = '0x06b65134068034952e45a1cd8ed92ae94a79c2e1' WHERE slug IN ('call-data-comrades', 'comrades-of-the-dead');
UPDATE collections SET "creatorAddress" = '0xf4249a4a9a105d604778c3d2181a90facb9c7783' WHERE slug IN ('nakamingos', 'misprint-mingos');
UPDATE collections SET "creatorAddress" = '0xebfd774c1c2008e56ce40e0a4504ebecc81b1921' WHERE slug IN ('24px', 'letterpunks');
UPDATE collections SET "creatorAddress" = '0xab9bbab61a9c06dc49aff2564c56452bc3f2be77' WHERE slug = 'scribed-bricks';
UPDATE collections SET "creatorAddress" = '0xc2172a6315c1d7f6855768f843c420ebb36eda97' WHERE slug = 'ethereum-punks';

-- The collections function returns it too, and when the collection's first item was inscribed
-- (shown as its month and year)

CREATE OR REPLACE FUNCTION public.fetch_collections_with_previews(preview_limit integer DEFAULT 25, show_inactive boolean DEFAULT false)
 RETURNS TABLE(ethscription json)
 LANGUAGE plpgsql
AS $function$BEGIN
    RETURN QUERY
    SELECT json_build_object(
        'id', c.id,
        'slug', c.slug,
        'name', c.name,
        'description', c.description,
        'singleName', c."singleName",
        'pluralName', COALESCE(c."pluralName", c."singleName" || 's'),
        'image', c.image,
        'supply', c.supply,
        'active', c.active,
        'mintEnabled', c."mintEnabled",
        'isMinting', c."isMinting",
        'hasBackgrounds', c."hasBackgrounds",
        'hasTransparentImages', c."hasTransparentImages",
        'createdAt', c."createdAt",
        'posterHashId', c."posterHashId",
        'website', c.website,
        'twitter', c.twitter,
        'discord', c.discord,
        'notifications', c.notifications,
        'defaultBackground', c."defaultBackground",
        'standalone', c.standalone,
        'adminAddress', c."adminAddress",
        'creatorAddress', c."creatorAddress",
        'firstInscribed', (SELECT min(f."createdAt") FROM public.ethscriptions f WHERE f.slug = c.slug),
        'ignoredTraitFilters', c."ignoredTraitFilters",
        'ignoredTraitFiltersForCounts', c."ignoredTraitFiltersForCounts",
        'mainTraits', c."mainTraits",
        'attributeOrder', c."attributeOrder",
        'contractAddress', c."contractAddress",
        'type', c."type",
        'attributesUpdatedAt', c."attributesUpdatedAt",
        'rarity', c."rarity",
        'hidden', c.hidden,
        'previews', json_agg(json_build_object(
            'hashId', e."hashId",
            'tokenId', e."tokenId",
            'slug', c.slug,
            'sha', e.sha
        )) FILTER (WHERE e."hashId" IS NOT NULL)
    )
    FROM public.collections c
    LEFT JOIN LATERAL (
        SELECT e."hashId", e."tokenId", e.sha
        FROM public.ethscriptions e
        WHERE e.slug = c.slug
        ORDER BY RANDOM()
        LIMIT preview_limit
    ) e ON true
    WHERE
        (CASE
            WHEN show_inactive = TRUE THEN c.active = FALSE
            ELSE c.active = TRUE
        END)
    GROUP BY c.id, c."creatorAddress", c.slug, c.name, c.image, c.description, c."singleName", c."pluralName", c.supply, c.active,
             c."mintEnabled", c."isMinting", c."hasBackgrounds", c."hasTransparentImages", c."createdAt", c."posterHashId",
             c.website, c.twitter, c.discord, c.notifications, c."defaultBackground", c.standalone,
             c."adminAddress", c."ignoredTraitFilters", c."ignoredTraitFiltersForCounts",
             c."mainTraits", c."attributeOrder", c."contractAddress", c."type";
END;$function$;

CREATE OR REPLACE FUNCTION public.fetch_collections_with_previews_sepolia(preview_limit integer DEFAULT 25, show_inactive boolean DEFAULT false)
 RETURNS TABLE(ethscription json)
 LANGUAGE plpgsql
AS $function$BEGIN
    RETURN QUERY
    SELECT json_build_object(
        'id', c.id,
        'slug', c.slug,
        'name', c.name,
        'description', c.description,
        'singleName', c."singleName",
        'pluralName', COALESCE(c."pluralName", c."singleName" || 's'),
        'image', c.image,
        'supply', c.supply,
        'active', c.active,
        'mintEnabled', c."mintEnabled",
        'isMinting', c."isMinting",
        'hasBackgrounds', c."hasBackgrounds",
        'hasTransparentImages', c."hasTransparentImages",
        'createdAt', c."createdAt",
        'posterHashId', c."posterHashId",
        'website', c.website,
        'twitter', c.twitter,
        'discord', c.discord,
        'notifications', c.notifications,
        'defaultBackground', c."defaultBackground",
        'standalone', c.standalone,
        'adminAddress', c."adminAddress",
        'creatorAddress', c."creatorAddress",
        'firstInscribed', (SELECT min(f."createdAt") FROM public.ethscriptions_sepolia f WHERE f.slug = c.slug),
        'ignoredTraitFilters', c."ignoredTraitFilters",
        'ignoredTraitFiltersForCounts', c."ignoredTraitFiltersForCounts",
        'mainTraits', c."mainTraits",
        'attributeOrder', c."attributeOrder",
        'contractAddress', c."contractAddress",
        'type', c."type",
        'attributesUpdatedAt', c."attributesUpdatedAt",
        'rarity', c."rarity",
        'hidden', c.hidden,
        'previews', json_agg(json_build_object(
            'hashId', e."hashId",
            'tokenId', e."tokenId",
            'slug', c.slug,
            'sha', e.sha
        )) FILTER (WHERE e."hashId" IS NOT NULL)
    )
    FROM public.collections_sepolia c
    LEFT JOIN LATERAL (
        SELECT e."hashId", e."tokenId", e.sha
        FROM public.ethscriptions_sepolia e
        WHERE e.slug = c.slug
        ORDER BY RANDOM()
        LIMIT preview_limit
    ) e ON true
    WHERE
        (CASE
            WHEN show_inactive = TRUE THEN c.active = FALSE
            ELSE c.active = TRUE
        END)
    GROUP BY c.id, c."creatorAddress", c.slug, c.name, c.image, c.description, c."singleName", c."pluralName", c.supply, c.active,
             c."mintEnabled", c."isMinting", c."hasBackgrounds", c."hasTransparentImages", c."createdAt", c."posterHashId",
             c.website, c.twitter, c.discord, c.notifications, c."defaultBackground", c.standalone,
             c."adminAddress", c."ignoredTraitFilters", c."ignoredTraitFiltersForCounts",
             c."mainTraits", c."attributeOrder", c."contractAddress", c."type";
END;$function$;
