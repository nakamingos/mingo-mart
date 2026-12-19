/**
 * A wallet's ethscriptions.com profile: JSON (application/vnd.esc.user.profile+json) the wallet
 * inscribed to the zero address from ethscriptions.com's profile form. The newest one counts:
 * that's how they're changed.
 */
export interface WalletProfile {
  /** The profile's own inscription */
  hashId: string;
  name: string | null;
  /** Its picture and banner, as URLs an <img> can load */
  image: string | null;
  banner: string | null;
  /** The picture's ethscription, when it is one (for a link to its page) */
  imageHashId: string | null;
  description: string | null;
  /** https://x.com/<handle>, from a Twitter (or X) link */
  twitter: string | null;
  /** The first other link, if any */
  website: string | null;
  /** The profile's JSON as inscribed: the editor starts from it, and keeps what it doesn't edit */
  json: Record<string, unknown>;
}
