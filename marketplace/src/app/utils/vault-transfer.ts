export interface VaultSelection {
  contract: string;
  tokenId: string;
  selected: string[];
}

export interface VaultMember {
  hashId: string;
  sha: string;
  slug: string;
  tokenId: number;
}

export function groupVaults(items: (Pick<VaultSelection, 'contract' | 'tokenId'> & { hashId: string })[]) {
  const groups = new Map<string, VaultSelection>();
  for (const { contract, tokenId, hashId } of items) {
    const key = contract.toLowerCase() + ':' + tokenId;
    const group = groups.get(key) ?? { contract: contract.toLowerCase(), tokenId, selected: [] as string[] };
    if (!group.selected.includes(hashId)) group.selected.push(hashId);
    groups.set(key, group);
  }
  return [...groups.values()];
}

type Balance = { coin: string; id?: string };
interface VaultMetadata {
  tokenId?: string;
  values?: Balance[];
  ownershipInfo?: { balances?: Balance[]; owner?: string; contract?: string };
  targetContract?: Record<string, string>;
}

// Match Emblem's two balance sources, as in the relay's resolveEmblemVaultToken.
// Checking the index alone would miss members outside our collections.
export function verifyVault(
  vault: VaultSelection, owner: string, metadata: VaultMetadata, members: VaultMember[], count: number | null,
) {
  const info = metadata.ownershipInfo;
  const contract = metadata.targetContract?.['1'] ?? info?.contract;
  const balances = [...(metadata.values ?? []), ...(info?.balances ?? [])];
  const ids = new Set(balances.map(balance => balance.id?.toLowerCase()));
  if (
    (metadata.tokenId != null && String(metadata.tokenId) !== vault.tokenId)
    || (contract && contract.toLowerCase() !== vault.contract)
    || (info?.owner && info.owner.toLowerCase() !== owner)
    || balances.some(balance => balance.coin !== 'ethscription' || !balance.id)
    || !members.length || members.length !== count || members.length !== ids.size
    || new Set(members.map(item => item.hashId)).size !== ids.size
    || members.some(item => !item.sha || !ids.has(item.hashId))
    || vault.selected.some(hash => !ids.has(hash))
  ) throw new Error('Incomplete or changed vault');

  return members.sort((a, b) => a.hashId.localeCompare(b.hashId));
}
