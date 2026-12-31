/** Reads each Ethscription ID in vault metadata, in order and without duplicates. */
export function readEmblemVaultHashIds(metadata: {
  values?: unknown;
  ownershipInfo?: { balances?: unknown };
} | null): string[] {
  const values = metadata?.values;
  const balances = metadata?.ownershipInfo?.balances;
  if (!Array.isArray(values) && !Array.isArray(balances)) {
    throw new Error('metadata has no asset list');
  }

  const assets = [...(Array.isArray(values) ? values : []), ...(Array.isArray(balances) ? balances : [])];
  const hashIds = new Set<string>();
  for (const asset of assets) {
    if (asset?.coin !== 'ethscription') continue;
    if (typeof asset.id !== 'string' || !/^0x[0-9a-f]{64}$/i.test(asset.id)) {
      throw new Error('metadata has an invalid ethscription ID');
    }
    hashIds.add(asset.id.toLowerCase());
  }
  return [...hashIds];
}
