/**
 * Whether an item was inscribed straight to someone else's wallet, not to its creator's own: the
 * activity lists then say "Created for" the recipient instead of "Created by".
 */
export function isCreatedForSomeoneElse(event: { from?: string | null; to?: string | null }): boolean {
  return !!event.from && !!event.to && event.from.toLowerCase() !== event.to.toLowerCase();
}
