import { Component, ViewChild, ViewChildren, QueryList, ElementRef, AfterViewInit, signal, ChangeDetectionStrategy } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule, FormBuilder, FormGroup, FormControl, Validators } from '@angular/forms';
import { Store } from '@ngrx/store';

import { ChatInstallation, ChatService, ChatUnavailableError, InboxStatus } from '@/services/chat.service';
import { Web3Service } from '@/services/web3.service';
import { ChatIdentity } from '@/models/chat';
import { DeviceListComponent } from '@/components/chat/device-list/device-list.component';
import { GlobalState } from '@/models/global-state';
import { WalletAddressDirective } from '@/directives/wallet-address.directive';

import { selectChatSigningIn, selectHasAccount } from '@/state/chat/chat.selectors';
import { setChatConnected } from '@/state/chat/chat.actions';
import { selectWalletAddress } from '@/state/app/app-state.selectors';
import { distinctUntilChanged, map, tap } from 'rxjs/operators';

@Component({
  standalone: true,
  imports: [
    AsyncPipe,
    ReactiveFormsModule,
    DeviceListComponent,
    WalletAddressDirective,
  ],
  selector: 'app-login',
  templateUrl: './login.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './login.component.scss'
})
export class LoginComponent {

  usePasscode = false;

  @ViewChild('signInButton') signInButton!: ElementRef<HTMLButtonElement>;
  @ViewChild('createAccountButton') createAccountButton!: ElementRef<HTMLButtonElement>;

  @ViewChildren('passcodeInput') passcodeInputs!: QueryList<ElementRef<HTMLInputElement>>;
  @ViewChildren('confirmInput') confirmInputs!: QueryList<ElementRef<HTMLInputElement>>;

  passcodeForm: FormGroup;
  passcodeConfirmForm: FormGroup;

  confirmingPasscode = signal(false);
  loading = signal(false);

  passcodeError = signal<string | null>(null);

  /** Signing in on its own with what this browser has */
  signingIn$ = this.store.select(selectChatSigningIn);
  /** The wallet's inbox on the network, whichever browser or app made it */
  inbox = signal<InboxStatus | 'checking' | 'error' | null>(null);
  /** The inbox's devices, when it has as many as XMTP allows and this browser isn't one */
  limit = signal<{ identity: ChatIdentity, inboxId: string, installations: ChatInstallation[] } | null>(null);
  /** Devices picked to remove */
  selected = signal<ReadonlySet<string>>(new Set());
  /** Which one is being signed in to */
  working = signal<ChatIdentity['kind'] | null>(null);
  /** The burner this browser already has */
  burner = signal<ChatIdentity | null>(null);
  error = signal<string | null>(null);

  hasAccount$ = this.store.select(selectHasAccount);
  walletConnected$ = this.store.select(selectWalletAddress).pipe(
    map((address) => !!address),
    tap((connected) => {
      if (connected && this.usePasscode) {
        setTimeout(() => {
          this.passcodeInputs.first?.nativeElement?.focus();
        }, 100);
      }
    })
  );

  constructor(
    private store: Store<GlobalState>,
    private fb: FormBuilder,
    private chatSvc: ChatService,
    public web3Svc: Web3Service,
  ) {
    this.passcodeForm = this.fb.group({
      d0: new FormControl('', [Validators.pattern('^[0-9]$')]),
      d1: new FormControl('', [Validators.pattern('^[0-9]$')]),
      d2: new FormControl('', [Validators.pattern('^[0-9]$')]),
      d3: new FormControl('', [Validators.pattern('^[0-9]$')])
    });

    this.chatSvc.burnerIdentity().then((burner) => this.burner.set(burner));

    // Whether the wallet has an inbox anywhere: this browser only knows about the ones made here
    this.store.select(selectWalletAddress).pipe(
      distinctUntilChanged(),
      takeUntilDestroyed(),
    ).subscribe((address) => {
      this.limit.set(null);
      this.error.set(null);
      if (!address) return this.inbox.set(null);
      this.inbox.set('checking');
      this.chatSvc.inboxStatus(address.toLowerCase() as `0x${string}`).then(
        (status) => this.inbox.set(status),
        (error) => {
          console.warn('Could not look up the XMTP inbox', error);
          this.inbox.set('error');
        },
      );
    });

    this.passcodeConfirmForm = this.fb.group({
      c0: new FormControl('', [Validators.pattern('^[0-9]$')]),
      c1: new FormControl('', [Validators.pattern('^[0-9]$')]),
      c2: new FormControl('', [Validators.pattern('^[0-9]$')]),
      c3: new FormControl('', [Validators.pattern('^[0-9]$')])
    });
  }

  /**
   * Handles input events for passcode digits
   * Manages single digit input and automatic focus advancement
   * @param event The input event
   * @param index The index of the current input field
   * @param type Whether this is for passcode or confirmation
   */
  async onInput(event: Event, index: number, type: 'passcode' | 'confirm'): Promise<void> {
    const input = event.target as HTMLInputElement;
    const isConfirmationInput = type === 'confirm';
    const controlPrefix = isConfirmationInput ? 'c' : 'd';
    const refs = isConfirmationInput ? this.confirmInputs.toArray() : this.passcodeInputs.toArray();

    // Make sure only one digit is entered
    if (input.value.length > 1) {
      input.value = input.value.slice(0, 1);
      this.passcodeForm.get(`${controlPrefix}${index}`)?.setValue(input.value);
    }

    // Move to next input if not the last input
    if (input.value.length === 1) {
      if (index < (refs.length - 1)) {
        refs[index + 1].nativeElement.focus();
        refs[index + 1].nativeElement.select();
      }
    }
  }

  /**
   * Handles focus events on input fields
   * Selects the content of the input when focused if it has a value
   * @param event The focus event
   */
  onFocus(event: FocusEvent): void {
    const input = event.target as HTMLInputElement;
    if (input.value) input.select();
  }

  /**
   * Initiates the passcode verification process
   * Sets the confirmingPasscode signal to true
   */
  async verifyPasscode() {
    this.confirmingPasscode.set(true);
    setTimeout(() => {
      this.confirmInputs.first?.nativeElement?.focus();
    }, 100);
  }

  /**
   * Handles the account creation process
   * Validates matching passcodes and creates a new XMTP user
   */
  async createAccount(): Promise<void> {
    this.passcodeError.set(null);
    this.loading.set(true);

    let passcode = '';

    if (this.usePasscode) {
      const passcodeValues = this.passcodeForm.value;
      passcode = `${passcodeValues.d0}${passcodeValues.d1}${passcodeValues.d2}${passcodeValues.d3}`;

      const confirmationValues = this.passcodeConfirmForm.value;
      const confirmation = `${confirmationValues.c0}${confirmationValues.c1}${confirmationValues.c2}${confirmationValues.c3}`;

      console.log({ passcode, confirmation });

      if (passcode !== confirmation) {
        this.passcodeError.set('Passcodes do not match.');
        this.loading.set(false);
        return;
      }
    }

    try {
      const walletClient = await this.web3Svc.getActiveWalletClient();
      const address = walletClient.account.address?.toLowerCase() as `0x${string}`;
      if (!address) {
        this.passcodeError.set('No wallet address found');
        this.loading.set(false);
        return;
      }

      const session = await this.chatSvc.createXmtpUser(passcode, { address, kind: 'wallet' });
      console.log('Successfully created XMTP user', session);
      this.store.dispatch(setChatConnected(session));
    } catch (error) {
      console.error('Error signing in to XMTP', error);
      this.passcodeError.set('Error signing in to XMTP');
    }

    this.confirmingPasscode.set(false);
    this.loading.set(false);
  }

  /**
   * Handles the sign in process for existing users
   * Attempts to connect to XMTP with the provided passcode
   */
  async signIn(): Promise<void> {
    this.passcodeError.set(null);
    this.loading.set(true);

    let passcode = '';

    if (this.usePasscode) {
      const passcodeValues = this.passcodeForm.value;
      passcode = `${passcodeValues.d0}${passcodeValues.d1}${passcodeValues.d2}${passcodeValues.d3}`;
      console.log({ passcode });
    }

    try {
      const walletClient = await this.web3Svc.getActiveWalletClient();
      const address = walletClient.account.address?.toLowerCase() as `0x${string}`;
      if (!address) {
        this.passcodeError.set('No wallet address found');
        this.loading.set(false);
        return;
      }

      const session = await this.chatSvc.connectExistingXmtpUser(passcode, { address, kind: 'wallet' });
      console.log('Successfully connected to XMTP', session);
      this.store.dispatch(setChatConnected(session));
    } catch (error) {
      console.error('Error signing in to XMTP', error);
      this.passcodeError.set('Error signing in to XMTP');
    }

    this.loading.set(false);
  }

  /**
   * Resets the component state to start over
   * Clears errors, forms, and resets the confirmation state
   */
  async startOver(): Promise<void> {
    this.passcodeError.set(null);
    this.confirmingPasscode.set(false);
    this.passcodeForm.reset();
    this.passcodeConfirmForm.reset();
  }

  /** Signs in with the wallet, asking for one to be connected first if none is */
  async signInWithWallet(): Promise<void> {
    if (!this.web3Svc.getCurrentAddress()) {
      this.error.set(null);
      await this.chatSvc.setMode('wallet');
      return this.web3Svc.connect();
    }
    await this.signInAs('wallet', () => this.activeIdentity());
  }

  /** Signs in with this browser's burner, making it if there isn't one: no wallet, no signature */
  async signInWithBurner(): Promise<void> {
    await this.signInAs('burner', () => this.chatSvc.getOrCreateBurner());
  }

  /**
   * Signs in to an inbox in this browser, making it if there isn't one. When the inbox has as many
   * devices as XMTP allows, lists them to remove some.
   */
  private async signInAs(kind: ChatIdentity['kind'], getIdentity: () => Promise<ChatIdentity>): Promise<void> {
    this.error.set(null);
    this.working.set(kind);
    try {
      const identity = await getIdentity();
      const result = await this.chatSvc.signIn(identity);
      if ('limit' in result) {
        // Oldest first: the likeliest to be browsers no longer used
        const installations = [...result.limit.installations].sort((a, b) => (a.added?.getTime() ?? 0) - (b.added?.getTime() ?? 0));
        this.limit.set({ identity, inboxId: result.limit.inboxId, installations });
        this.selected.set(new Set());
      } else {
        this.store.dispatch(setChatConnected(result));
      }
    } catch (error) {
      console.error('Error signing in to XMTP', error);
      this.error.set(this.errorMessage(error));
    }
    this.working.set(null);
  }

  /** Removes the picked devices, then signs in here */
  async removeAndSignIn(): Promise<void> {
    const devices = this.limit();
    if (!devices || !this.selected().size) return;

    const { identity } = devices;
    this.error.set(null);
    this.working.set(identity.kind);
    try {
      const remove = devices.installations.filter((installation) => this.selected().has(installation.id));
      await this.chatSvc.revokeInstallations(identity, devices.inboxId, remove);
    } catch (error) {
      console.error('Error removing XMTP devices', error);
      this.error.set(this.errorMessage(error));
      this.working.set(null);
      return;
    }
    this.limit.set(null);
    await this.signInAs(identity.kind, async () => identity);
  }

  private async activeIdentity(): Promise<ChatIdentity> {
    const walletClient = await this.web3Svc.getActiveWalletClient();
    const address = walletClient.account?.address?.toLowerCase() as `0x${string}` | undefined;
    if (!address) throw new Error('No wallet address found');
    return { address, kind: 'wallet' };
  }

  private errorMessage(error: unknown): string {
    if (error instanceof ChatUnavailableError) return error.message;
    const text = String((error as { shortMessage?: string, message?: string })?.shortMessage ?? (error as Error)?.message ?? error);
    if (/reject|denied|cancel/i.test(text)) return 'You cancelled the signature.';
    return 'Couldn\'t sign in to XMTP. Try again.';
  }
}
