import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, input, output, signal, viewChild } from '@angular/core';
import { Store } from '@ngrx/store';

import { GlobalState, Notification } from '@/models/global-state';
import { WalletProfile } from '@/models/profile';
import { DataService, parseProfileJson } from '@/services/data.service';
import { UtilService } from '@/services/util.service';
import { Web3Service } from '@/services/web3.service';
import { txErrorMessage } from '@/utils/tx-error-message';
import { zeroAddress } from 'viem';
import { upsertNotification } from '@/state/notification/notification.actions';
import { TOP_LEVEL_DOMAINS } from '@/constants/top-level-domains';

const PROFILE_MIMETYPE = 'application/vnd.esc.user.profile+json';

/**
 * The biggest profile we send, in bytes of calldata: Ethereum nodes won't relay a transaction over
 * 128 KiB (signature and all), so a bigger one would never be mined
 */
const PROFILE_MAX_BYTES = 120_000;

/** The longest name and bio the wallet page shows (parseWalletProfile cuts them there) */
export const PROFILE_NAME_MAX = 60;
export const PROFILE_DESCRIPTION_MAX = 2000;

type Field = 'name' | 'description' | 'image' | 'banner' | 'twitter' | 'website';

/** Under this tall, the description box stays small (an iPhone SE's view is 667px) */
const SHORT_SCREEN_HEIGHT = 700;

/**
 * A wallet's own profile editor, styled like the auction cards. Saving inscribes the profile the way
 * ethscriptions.com does (JSON, application/vnd.esc.user.profile+json, sent to the zero address):
 * the newest one is the profile, there and here. Keys and links it doesn't edit are kept.
 *
 * Website is ours: a { title: 'Website', url } in the profile's links, beside Twitter's.
 * ethscriptions.com's form has no such field, but the links list is theirs, so the profile stays
 * theirs too; the wallet page shows the first link that isn't X's as its website.
 */
@Component({
  selector: 'app-profile-editor',
  standalone: true,
  templateUrl: './profile-editor.component.html',
  styleUrls: ['./profile-editor.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.role]': 'inPanel() ? null : "dialog"',
    'aria-label': 'Edit Profile',
    '[class.in-panel]': 'inPanel()',
    '(click)': '$event.stopPropagation()',
  },
})
export class ProfileEditorComponent {

  address = input.required<string>();
  profile = input<WalletProfile | null>(null);

  closed = output<void>();
  /** In the side panel (phones): no card or close button of its own, and its Back is the panel's */
  inPanel = input(false);

  private description = viewChild<ElementRef<HTMLTextAreaElement>>('description');
  private views = viewChild<ElementRef<HTMLElement>>('views');
  /** The form's height when the preview opens: the preview keeps it, so the card doesn't change size */
  viewsHeight = signal<number | null>(null);

  /** Switching between editing and the preview: like the side panel's views (not on opening) */
  private switched = signal(false);
  viewEnter = computed(() => this.switched() ? 'view-enter' : '');
  viewLeave = computed(() => this.switched() ? 'view-leave' : '');

  nameMax = PROFILE_NAME_MAX;
  descriptionMax = PROFILE_DESCRIPTION_MAX;

  /** What's typed, starting from the profile as inscribed */
  values = signal<Record<Field, string>>({ name: '', description: '', image: '', banner: '', twitter: '', website: '' });
  private initial = '';

  /** checking: the ethscription IDs; wallet: waiting for the wallet; pending: sent, waiting for a block */
  status = signal<'idle' | 'checking' | 'wallet' | 'pending'>('idle');
  error = signal<string | null>(null);

  /** The finished profile, checked and shown before it's inscribed (Save on it sends it) */
  preview = signal<{ json: Record<string, unknown>; profile: WalletProfile | null } | null>(null);
  /** The preview's picture and banner: small pixel art drawn in blocks; one that won't load, hidden */
  picturePixelated = signal(false);
  bannerPixelated = signal(false);
  pictureFailed = signal(false);
  bannerFailed = signal(false);
  /** The website's domain doesn't seem to exist (a warning on the preview: it can still be saved) */
  websiteWarning = signal<string | null>(null);

  /** Under the Website field: an ENS name (saved as its eth.limo address) or an X link */
  websiteNote = computed(() => {
    const typed = this.values().website.trim();
    if (!typed) return null;
    const checked = checkWebsite(typed);
    if ('url' in checked && checked.url !== withScheme(typed)) {
      return `ENS names aren't web addresses: this saves as ${checked.url}, which opens your ENS site through eth.limo.`;
    }
    if (isXLink(withScheme(typed))) return 'That\'s an X link: it will show as your website, not your Twitter.';
    return null;
  });

  /** On the preview: a picture that doesn't load. A new one can't be saved; one already saved, a warning */
  imageNotes = computed(() => {
    const preview = this.preview();
    if (!preview) return [];
    const old = this.profile()?.json ?? {};
    const notes: { text: string; blocking: boolean }[] = [];
    for (const [failed, key, label] of [[this.pictureFailed(), 'image', 'profile image'], [this.bannerFailed(), 'banner', 'banner']] as const) {
      if (!failed) continue;
      const blocking = preview.json[key] !== old[key];
      notes.push({
        text: blocking
          ? `The new ${label} doesn't load as an image: go back and change it.`
          : `Your ${label} doesn't load as an image, here or on ethscriptions.com.`,
        blocking,
      });
    }
    return notes;
  });
  imageBlocked = computed(() => this.imageNotes().some((note) => note.blocking));

  /** What Save would inscribe, or what's wrong with a field */
  private built = computed(() => this.build(this.values()));

  /** A field differs from what it started as */
  edited = computed(() => JSON.stringify(this.values()) !== this.initial);

  /** Edited, but to the profile as it is (spaces, twitter.com typed as x.com, https:// added) */
  unchanged = computed(() => this.edited() && !this.changed());

  /**
   * A field was edited, and the profile it makes isn't the current one (an edit that only adds
   * spaces trims back to it, and would inscribe a copy)
   */
  changed = computed(() => {
    if (!this.edited()) return false;
    const built = this.built();
    return 'error' in built || canonical(built.json) !== canonical(this.profile()?.json ?? {});
  });

  constructor(
    private store: Store<GlobalState>,
    private dataSvc: DataService,
    private utilSvc: UtilService,
    private web3Svc: Web3Service,
    private el: ElementRef<HTMLElement>,
  ) {
    // A saved description, or one typed and not saved yet, shown whole whenever its box appears
    // (opening, and back from the preview)
    effect(() => {
      if (!this.description()) return;
      requestAnimationFrame(() => {
        this.fillPanel();
        this.fitDescription();
      });
    });
  }

  /**
   * In the side panel on a tall phone: the description box takes the room left under the form, so
   * Preview (and the preview's Save, which keeps the form's height) sits near the screen's bottom
   */
  private fillPanel(): void {
    const box = this.description()?.nativeElement;
    if (!box || !this.inPanel()) return;
    const submit = box.closest('form')?.querySelector('button[type=submit]');
    if (!submit) return;
    box.style.minHeight = '';

    // The panel that scrolls it (outside this editor: its own .scroll counts as a scroller, being
    // overflow-x hidden): how far down its content the button ends, and how tall it shows
    let scroller: HTMLElement | null = this.el.nativeElement.parentElement;
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const top = scroller ? scroller.getBoundingClientRect().top : 0;
    const shown = scroller ? scroller.clientHeight : innerHeight;
    const bottom = submit.getBoundingClientRect().bottom - top + (scroller?.scrollTop ?? 0);

    // The view's 3rem under it, as fitDescription leaves
    const room = shown - bottom - 30;
    if (room > 0) box.style.minHeight = `${box.offsetHeight + room}px`;
  }

  ngOnInit(): void {
    const json = this.profile()?.json ?? {};
    const text = (value: unknown) => typeof value === 'string' ? value : '';
    const xLink = findXLink(json);
    const websiteLink = findWebsiteLink(json);
    this.values.set({
      name: text(json['name']),
      description: text(json['description']),
      // An ethscription shows as its ID (saved as esc://ethscriptions/<id>/data again)
      image: ethscriptionId(text(json['image'])),
      banner: ethscriptionId(text(json['banner'])),
      twitter: text(xLink?.url),
      website: text(websiteLink?.url),
    });
    this.initial = JSON.stringify(this.values());
  }

  /**
   * Under a picture field: an inline (data:) image's size and gas, or that it's too big to send; an
   * http:// link that https pages may block. Null for anything else.
   */
  imageHint(value: string): { text: string; error: boolean } | null {
    const text = value.trim();
    if (/^http:\/\//i.test(text)) {
      return { text: 'An http:// link can be blocked on secure (https://) sites like this one: use https:// if the image has it.', error: false };
    }
    if (!/^data:/i.test(text)) return null;
    const bytes = byteLength(text);
    if (bytes > PROFILE_MAX_BYTES) {
      return { text: `This inline image is ${formatBytes(bytes)}: too big to send (Ethereum nodes won't pass on a transaction over about 128 KB). Use a smaller image, a URL or an ethscription ID.`, error: true };
    }
    return { text: `An inline image goes inside your profile: this one adds ${formatBytes(bytes)} to the transaction, so it costs more gas than a URL or ethscription ID, and again every time you save.`, error: false };
  }

  set(field: Field, value: string): void {
    this.values.update((values) => ({ ...values, [field]: value }));
    this.error.set(null);
  }

  /** The profile JSON the fields make, kept keys and links included */
  private build(values: Record<Field, string>): { json: Record<string, unknown> } | { error: string } {
    const image = imageValue(values.image);
    const banner = imageValue(values.banner);
    if (image === null) return { error: 'Profile image: a web address (https://…), an ethscription ID (0x…) or a data:image URI' };
    if (banner === null) return { error: 'Banner image: a web address (https://…), an ethscription ID (0x…) or a data:image URI' };
    const twitter = values.twitter.trim() ? xUrl(values.twitter) : '';
    if (twitter === null) return { error: 'Twitter: an X handle (@name) or its link (https://x.com/name)' };
    const checkedWebsite = values.website.trim() ? checkWebsite(values.website) : { url: '' };
    if ('error' in checkedWebsite) return { error: `Website: ${checkedWebsite.error}` };
    const website = checkedWebsite.url;

    // The editor's fields first, in ethscriptions.com's order, then anything else it had. A link
    // that still goes to the same place stays as it was written (twitter.com, no https://)
    const old = this.profile()?.json ?? {};
    const oldX = findXLink(old);
    const oldWebsite = findWebsiteLink(old);
    // (Letter case and a trailing slash don't make it another place)
    const key = (value: string | null | undefined) => value?.toLowerCase().replace(/\/+$/, '');
    const same = (link: { url?: unknown } | undefined, url: string, normalize: (value: string) => string | null) =>
      typeof link?.url === 'string' && key(normalize(link.url)) === key(url) ? link.url : url;
    const links = [
      ...(twitter ? [{ title: 'Twitter', url: same(oldX, twitter, xUrl) }] : []),
      ...(website ? [{ title: 'Website', url: same(oldWebsite, website, websiteUrl) }] : []),
      ...profileLinks(old).filter((link) => link !== oldX && link !== oldWebsite && !isXLink(link.url)),
    ];
    const json: Record<string, unknown> = {};
    if (values.name.trim()) json['name'] = values.name.trim();
    if (values.description.trim()) json['description'] = values.description.trim();
    if (image) json['image'] = image;
    if (banner) json['banner'] = banner;
    if (links.length) json['links'] = links;
    for (const [key, value] of Object.entries(old)) {
      if (!['name', 'description', 'image', 'banner', 'links'].includes(key)) json[key] = value;
    }
    return { json };
  }

  /** Checks the fields, then shows the profile they make, to save from there */
  async review(): Promise<void> {
    if (this.status() !== 'idle' || !this.changed()) return;

    const built = this.built();
    if ('error' in built) return this.error.set(built.error);
    const { json } = built;

    // Too big to be relayed, so never mined (an inline picture, mostly)
    const bytes = byteLength(`data:${PROFILE_MIMETYPE},${JSON.stringify(json)}`);
    if (bytes > PROFILE_MAX_BYTES) {
      return this.error.set(`Your profile is ${formatBytes(bytes)}: too big to send (Ethereum nodes won't pass on a transaction over about 128 KB). Use a smaller inline image, a URL or an ethscription ID.`);
    }

    // A base64 picture has to be one the browser can draw (here, before any gas)
    for (const [key, label] of [['image', 'Profile image'], ['banner', 'Banner image']] as const) {
      const value = json[key];
      if (typeof value === 'string' && /^data:/i.test(value) && !(await drawable(value))) {
        return this.error.set(`${label}: that inline data isn't an image the browser can show`);
      }
    }

    // A new picture given as an ethscription ID has to exist, and be an image: ethscriptions.com
    // shows profile pictures and banners as <img>s (text or HTML shows broken there), as we do
    this.status.set('checking');
    const old = this.profile()?.json ?? {};
    for (const [key, label] of [['image', 'Profile image'], ['banner', 'Banner image']] as const) {
      const hashId = escId(json[key]);
      if (!hashId || json[key] === old[key]) continue;
      const mimetype = await this.dataSvc.ethscriptionMimetype(hashId);
      // Null: neither API answered, and it goes as typed
      if (mimetype === null || (mimetype && mimetype.startsWith('image/'))) continue;
      this.status.set('idle');
      return this.error.set(mimetype === false
        ? `${label}: there's no ethscription with that ID`
        : `${label}: that ethscription is ${mimetype}, not an image`);
    }

    // A new website whose domain doesn't exist (a typo, most likely): a warning, it can still go
    this.websiteWarning.set(null);
    const website = findWebsiteLink(json)?.url;
    if (typeof website === 'string' && website !== findWebsiteLink(old)?.url) {
      const host = hostOf(website);
      if (host && !host.endsWith('.eth.limo') && await this.dataSvc.domainExists(host) === false) {
        this.websiteWarning.set(`Website: ${host} doesn't seem to exist. Check the spelling.`);
      }
    }
    this.status.set('idle');

    this.picturePixelated.set(false);
    this.bannerPixelated.set(false);
    this.pictureFailed.set(false);
    this.bannerFailed.set(false);
    this.switched.set(true);
    this.viewsHeight.set(this.views()?.nativeElement.getBoundingClientRect().height ?? null);
    this.preview.set({ json, profile: parseProfileJson(json, '') });
  }

  /** Back from the preview to the fields, as they were typed */
  /**
   * Where there's room, the description box grows to show all its text, but not past the room it
   * has (Preview stays in view). Short screens (under 700px tall) keep it at its two lines: longer
   * text scrolls inside, and it can be dragged taller. It never shrinks.
   */
  fitDescription(): void {
    const box = this.description()?.nativeElement;
    if (!box || innerHeight < SHORT_SCREEN_HEIGHT || box.scrollHeight <= box.clientHeight) return;

    let room: number;
    if (this.inPanel()) {
      // The panel scrolls the page-tall view: up to the screen's bottom, less the view's 3rem under it
      const submit = box.closest('form')?.querySelector('button[type=submit]');
      if (!submit) return;
      room = innerHeight - submit.getBoundingClientRect().bottom - 30;
    } else {
      // The card scrolls inside itself past its most height
      const scroll = box.closest<HTMLElement>('.scroll');
      if (!scroll) return;
      room = parseFloat(getComputedStyle(scroll).maxHeight) - scroll.scrollHeight;
    }
    const height = Math.min(box.scrollHeight, box.clientHeight + Math.max(0, room));
    if (height > box.clientHeight) box.style.height = `${height}px`;
  }

  back(): void {
    if (this.status() !== 'idle') return;
    this.switched.set(true);
    this.preview.set(null);
    this.error.set(null);
  }

  /** Small pixel art (shown at twice its size or more) is drawn in blocks, like the wallet page's */
  isPixelArt(img: HTMLImageElement): boolean {
    return img.naturalWidth > 0 && img.naturalWidth * 2 <= img.clientWidth * devicePixelRatio;
  }

  /** Inscribes the previewed profile */
  async save(): Promise<void> {
    const json = this.preview()?.json;
    if (!json || this.status() !== 'idle' || this.imageBlocked()) return;
    this.error.set(null);

    // Ethscriptions skips content that's been inscribed before (going back to an earlier profile):
    // a space after the JSON makes it new, and changes nothing it says
    // If neither api.ethscriptions.com nor Floored's copy answers, the space goes on anyway
    let dataUri = `data:${PROFILE_MIMETYPE},${JSON.stringify(json)}`;
    for (let i = 0; i < 5; i++) {
      const exists = await this.dataSvc.contentExists(dataUri);
      if (exists === false) break;
      dataUri += ' ';
      if (exists === null) break;
    }

    let notification: Notification = {
      id: this.utilSvc.createIdFromString('profile' + this.address() + Date.now()),
      timestamp: Date.now(),
      type: 'wallet',
      function: 'profile',
    };
    this.store.dispatch(upsertNotification({ notification }));
    this.status.set('wallet');

    try {
      const hash = await this.web3Svc.inscribeProfile(dataUri);
      notification = { ...notification, type: 'pending', hash };
      this.store.dispatch(upsertNotification({ notification }));
      this.status.set('pending');

      const outcome = await this.web3Svc.waitForOutcome(hash);
      if (!outcome.success) throw new Error('The transaction failed');
      // A smart account routes it through its own contract: it doesn't count as the wallet's profile
      if (outcome.to?.toLowerCase() !== zeroAddress) {
        throw new Error('Your wallet sent this through its own smart-account contract, so Ethscriptions won\'t count it as your profile. If MetaMask shows "Added protection", untick it and save again.');
      }

      this.dataSvc.setSavedProfile(this.address(), hash, json);
      notification = { ...notification, type: 'complete', hash };
      this.store.dispatch(upsertNotification({ notification }));
      this.closed.emit();
    } catch (err) {
      console.log(err);
      notification = { ...notification, type: 'error', detail: err };
      this.store.dispatch(upsertNotification({ notification }));
      // Here too, on the preview (Save tries again, Back goes to the fields)
      this.error.set(txErrorMessage(err));
      this.status.set('idle');
    }
  }
}

/** JSON with every object's keys sorted, to compare two profiles whatever their key order */
function canonical(value: unknown): string {
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as any)[k])]))
    : v;
  return JSON.stringify(sort(value));
}

/** A profile's links ({ title, url }), as inscribed */
function profileLinks(json: Record<string, unknown>): Link[] {
  const links = json['links'];
  return Array.isArray(links) ? links.filter((link) => link && typeof link === 'object') : [];
}

type Link = { title?: unknown; url?: unknown };

function titled(json: Record<string, unknown>, title: RegExp): Link | undefined {
  return profileLinks(json).find((link) => typeof link.title === 'string' && title.test(link.title.trim()));
}

/**
 * The link the wallet page shows as the website (as parseProfileJson reads it): the one titled
 * Website (it can be an X link: an alt account), else the first that isn't X's and is a web address
 */
function findWebsiteLink(json: Record<string, unknown>): Link | undefined {
  const isWeb = (link: Link | undefined) => typeof link?.url === 'string' && /^https?:\/\/[^\s"'/]+\.[^\s"']+$/i.test(withScheme(link.url));
  const website = titled(json, /^website$/i);
  return isWeb(website) ? website : profileLinks(json).find((link) => !isXLink(link.url) && isWeb(link));
}

/** The profile's X link: the one titled Twitter (or X), else the first X link that isn't its website */
function findXLink(json: Record<string, unknown>): Link | undefined {
  const twitter = titled(json, /^(?:twitter|x)$/i);
  if (isXLink(twitter?.url)) return twitter;
  const website = titled(json, /^website$/i);
  return profileLinks(json).find((link) => link !== website && isXLink(link.url));
}

/** https:// in front of a web address that has no scheme (example.com) */
function withScheme(value: string): string {
  const text = value.trim();
  return /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
}

/**
 * A website as saved: https:// added when it has none, an ENS name (name.eth) as its eth.limo
 * address; or what's wrong with it (not a web address, or not a real domain ending: .con, .nett)
 */
function checkWebsite(typed: string): { url: string } | { error: string } {
  const text = withScheme(typed);
  if (!/^https?:\/\/[^\s"']+$/i.test(text)) return { error: 'a web address (https://…)' };
  const url = text.replace(/^(https?:\/\/(?:[^/?#@]*@)?[^/?#:@]+\.eth)(?=[:/?#]|$)/i, '$1.limo');
  const host = hostOf(url);
  if (!host || !host.includes('.')) return { error: 'a web address (https://…)' };
  const ending = host.split('.').pop()!;
  if (!TOP_LEVEL_DOMAINS.has(ending)) return { error: `.${ending} isn't a real domain ending` };
  return { url };
}

/** For comparing an old link with a typed one */
function websiteUrl(value: string): string | null {
  const checked = checkWebsite(value);
  return 'url' in checked ? checked.url : null;
}

/** A web address's host, lowercase (xn-- for an internationalized one); null if it doesn't parse */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function formatBytes(bytes: number): string {
  return bytes < 1000 ? `${bytes} bytes` : `${(bytes / 1000).toFixed(1)} KB`;
}

function isXLink(url: unknown): boolean {
  return typeof url === 'string' && /(?:^|[/.@])(?:twitter|x)\.com\//i.test(url.trim());
}

/** https://x.com/<handle> from @handle, a bare handle or an X or Twitter link; null if it's none */
function xUrl(value: string): string | null {
  const text = value.trim();
  const handle = /^@?([a-z0-9_]{1,15})$/i.exec(text)?.[1]
    ?? /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:twitter|x)\.com\/+@?([a-z0-9_]{1,15})\/*(?:[?#].*)?$/i.exec(text)?.[1];
  return handle ? `https://x.com/${handle}` : null;
}

/** Whether an image (a data: URI) loads and decodes in the browser */
function drawable(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth > 0 && img.naturalHeight > 0);
    img.onerror = () => resolve(false);
    img.src = src;
  });
}

/**
 * A picture as saved: an ethscription ID wrapped as esc://ethscriptions/<id>/data (ethscriptions.com's
 * own form), a web address or a data: image as typed; '' for none, null for something the wallet
 * page couldn't show
 */
function imageValue(typed: string): string | null {
  const value = typed.trim();
  if (!value) return '';
  if (/^0x[0-9a-f]{64}$/i.test(value)) return `esc://ethscriptions/${value.toLowerCase()}/data`;
  if (/^https?:\/\/[^\s"']+$/i.test(value) || /^data:image\//i.test(value)) return value;
  if (/^esc:\/\/ethscriptions\/0x[0-9a-f]{64}(?:\/data)?$/i.test(value)) return value;
  return null;
}

/** The ethscription ID in an esc://ethscriptions/<id>(/data) picture; null for any other */
function escId(value: unknown): string | null {
  return typeof value === 'string' ? /^esc:\/\/ethscriptions\/(0x[0-9a-f]{64})(?:\/data)?$/i.exec(value)?.[1]?.toLowerCase() ?? null : null;
}

/** esc://ethscriptions/<id>/data as its ID, for the field; anything else as it is */
function ethscriptionId(value: string): string {
  return /^esc:\/\/ethscriptions\/(0x[0-9a-f]{64})\/data$/i.exec(value.trim())?.[1] ?? value;
}
