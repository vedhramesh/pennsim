// The chat box (bottom left): recent lines fade after a while; Enter (or the 💬 button) opens a box
// to type in, Enter sends, Esc closes. Under it, how many people are in your room. A line the
// filter catches isn't sent and locks chat in this browser for good (shared/chatFilter.ts).
import type { Multiplayer } from '../net/Multiplayer';

export class Chat {
  private log: HTMLDivElement;
  private box: HTMLDivElement;
  private input: HTMLInputElement;
  private status: HTMLDivElement;
  private open_ = false;
  onOpenChange: ((open: boolean) => void) | null = null;

  constructor(
    private readonly mp: Multiplayer,
    private readonly touch: boolean,
  ) {
    const hud = document.getElementById('hud')!;
    const wrap = document.createElement('div');
    wrap.id = 'chat';
    wrap.classList.toggle('touch', touch);
    this.log = document.createElement('div');
    this.log.id = 'chat-log';
    this.box = document.createElement('div');
    this.box.id = 'chat-box';
    this.box.classList.add('hidden');
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.maxLength = 120;
    this.input.autocomplete = 'off';
    this.input.spellcheck = true;
    this.input.enterKeyHint = 'send';
    this.box.append(this.input);
    this.status = document.createElement('div');
    this.status.id = 'chat-status';
    wrap.append(this.log, this.box, this.status);
    hud.append(wrap);
    const btn = document.createElement('button');
    btn.id = 'btn-chat';
    btn.className = 'hud-btn';
    btn.ariaLabel = 'Chat';
    btn.title = 'Chat (Enter)';
    btn.textContent = '💬';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.open_) this.close();
      else this.open();
    });
    hud.append(btn);
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.send();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    this.input.addEventListener('blur', () => this.touch && setTimeout(() => this.open_ && this.close(), 150));
    this.refresh();
  }

  get isOpen(): boolean {
    return this.open_;
  }

  open(): void {
    if (this.open_) return;
    this.open_ = true;
    if (document.pointerLockElement) document.exitPointerLock();
    this.box.classList.remove('hidden');
    document.getElementById('chat')!.classList.add('open');
    this.lockedUi();
    this.onOpenChange?.(true);
    // focus now, not on the next tick: keys typed in between would go to the game (M opens the map)
    this.input.focus();
  }

  close(): void {
    if (!this.open_) return;
    this.open_ = false;
    this.input.blur();
    this.input.value = '';
    this.box.classList.add('hidden');
    document.getElementById('chat')!.classList.remove('open');
    this.onOpenChange?.(false);
  }

  private lockedUi(): void {
    const off = this.mp.chatIsLocked || this.mp.status !== 'on';
    // read-only, not disabled: a disabled box can't hold focus, and Esc would fall through to the menu
    this.input.readOnly = off;
    this.input.classList.toggle('off', off);
    this.input.placeholder = this.mp.chatIsLocked ? "Chat's locked on this browser." : this.mp.status !== 'on' ? 'Not connected right now.' : 'Say something (Enter to send, Esc to close)';
  }

  private send(): void {
    const text = this.input.value;
    const r = this.mp.say(text);
    if (r === 'sent' || r === 'empty') return this.close();
    if (r === 'slow') return this.system('Slow down a sec.');
    if (r === 'blocked' || r === 'locked') {
      this.system("That's not allowed here. Chat's locked on this browser.");
      this.input.value = '';
      this.lockedUi();
      return;
    }
    if (r === 'offline') this.system('Not connected right now.');
  }

  /** a line someone said */
  line(name: string, text: string, mine = false): void {
    const el = document.createElement('div');
    el.className = 'chat-line' + (mine ? ' mine' : '');
    const b = document.createElement('b');
    b.textContent = name;
    el.append(b, document.createTextNode(' ' + text));
    this.push(el);
  }

  /** a note from the game */
  system(text: string): void {
    const el = document.createElement('div');
    el.className = 'chat-line sys';
    el.textContent = text;
    this.push(el);
  }

  private push(el: HTMLDivElement): void {
    this.log.append(el);
    while (this.log.children.length > 30) this.log.firstElementChild!.remove();
    setTimeout(() => el.classList.add('old'), 15000);
  }

  /** the line under the box: who's here (or that you're playing alone) */
  refresh(): void {
    const mp = this.mp;
    const n = mp.peers.size;
    this.status.textContent =
      mp.status === 'on' ? `● ${n + 1} here${mp.me ? ` · you're ${mp.me.name}` : ''}${this.touch ? '' : ' · Enter to chat'}` : mp.status === 'connecting' ? '○ connecting…' : '○ playing solo (multiplayer offline)';
    this.status.classList.toggle('on', mp.status === 'on');
    if (this.open_) this.lockedUi();
  }
}
