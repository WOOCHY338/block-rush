// Keyboard + touch input, sampled once per simulation tick.
import { IN_LEFT, IN_RIGHT, IN_JUMP, IN_DASH } from '../../shared/physics.ts';
import { settings } from '../state/settings.ts';

const LEFT = new Set(['ArrowLeft', 'KeyA']);
const RIGHT = new Set(['ArrowRight', 'KeyD']);
const JUMP = new Set(['Space', 'KeyW', 'ArrowUp', 'KeyZ']);
/** RUSH dash. */
const DASH = new Set(['ShiftLeft', 'ShiftRight', 'KeyX', 'KeyK']);

export class Input {
  private keys = new Set<string>();
  touch = 0;
  /** Set by the touch pads: forget the fingers that are down. */
  onClearTouch: (() => void) | null = null;
  private onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const code = e.code;
    if (LEFT.has(code) || RIGHT.has(code) || JUMP.has(code) || DASH.has(code)) {
      e.preventDefault();
      if (e.type === 'keydown') this.keys.add(code);
      else this.keys.delete(code);
    }
  };
  private onBlur = () => { this.keys.clear(); this.clearTouch(); };

  /** Lets go of every touch pad (pause, blur): a finger must be lifted and put down again. */
  clearTouch() { this.touch = 0; this.onClearTouch?.(); }

  attach() {
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKey);
    window.addEventListener('blur', this.onBlur);
  }

  detach() {
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKey);
    window.removeEventListener('blur', this.onBlur);
    this.keys.clear();
  }

  bits(): number {
    let b = this.touch;
    for (const k of this.keys) {
      if (LEFT.has(k)) b |= IN_LEFT;
      else if (RIGHT.has(k)) b |= IN_RIGHT;
      else if (JUMP.has(k)) b |= IN_JUMP;
      else if (DASH.has(k)) b |= IN_DASH;
    }
    // opposite directions cancel
    if ((b & IN_LEFT) && (b & IN_RIGHT)) b &= ~(IN_LEFT | IN_RIGHT);
    return b;
  }
}

export const isTouchDevice = () => typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0) && matchMedia('(pointer: coarse)').matches;

/** On-screen pads are drawn. */
export function touchShown(): boolean {
  const mode = settings.get().touch;
  return mode === 'on' || (mode === 'auto' && isTouchDevice());
}

/** Phone layout: compact HUD with buttons for everything that needs a key elsewhere. */
export const phoneUI = () => touchShown() || isTouchDevice();

/** Class names of a game screen. */
export const raceClass = () => 'race' + (phoneUI() ? ' tc' : '') + (touchShown() ? ' pads' : '');
