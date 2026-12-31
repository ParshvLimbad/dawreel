// Everything that comes, goes or is pressed is animated here, with GSAP. A component only says what kind of
// thing it is, with data-motion:
//   dialog, fade, pop   come and go (pop: menus, popovers and tips, out of the button they belong to)
//   open                makes room for itself, and gives it back when it goes
//   grow                like open, but goes at once
//   view                a whole screen; the children of a data-motion-list in it follow one after the other
// React takes an element away at once, so what is seen leaving is a copy that cannot be clicked.
import { gsap } from 'gsap';

/**
 * A setting of the app and not that of Windows, which many turn off there only to make their PC faster,
 * and which would leave them without any animation here and no way to know why.
 */
export function applyAnimations(on: boolean): void {
  document.documentElement.toggleAttribute('data-still', !on);
}
export const still = (): boolean => document.documentElement.hasAttribute('data-still') || document.hidden;

const IN = 'power3.out';
const OUT = 'power2.in';

const gapOf = (el: Element) => parseFloat(getComputedStyle(el.parentElement!).rowGap) || 0;

function openUp(el: HTMLElement) {
  gsap.from(el, {
    height: 0,
    paddingTop: 0,
    paddingBottom: 0,
    marginTop: 0,
    marginBottom: -gapOf(el),
    opacity: 0,
    overflow: 'hidden',
    duration: 0.3,
    ease: IN,
    clearProps: 'height,paddingTop,paddingBottom,marginTop,marginBottom,opacity,overflow',
  });
}

function rise(els: Element[]) {
  gsap.from(els, {
    y: 10,
    opacity: 0,
    duration: 0.35,
    ease: IN,
    stagger: { amount: Math.min(0.3, els.length * 0.03) },
    clearProps: 'transform,opacity',
  });
}

function enter(el: HTMLElement | SVGElement, kind: string) {
  if (kind === 'dialog') {
    // Dialogs are centred with a transform of their own.
    gsap.fromTo(
      el,
      { xPercent: -50, yPercent: -50, x: 0, y: 14, scale: 0.96, opacity: 0 },
      { y: 0, scale: 1, opacity: 1, duration: 0.3, ease: IN, clearProps: 'transform,opacity' },
    );
  } else if (kind === 'pop') {
    const up = (el as HTMLElement).dataset.side === 'top';
    gsap.from(el, {
      y: up ? 6 : -6,
      scale: 0.96,
      opacity: 0,
      transformOrigin: up ? '50% 100%' : '50% 0%',
      duration: 0.2,
      ease: IN,
      clearProps: 'transform,transformOrigin,opacity',
    });
  } else if (kind === 'fade') {
    gsap.from(el, { opacity: 0, duration: 0.25, ease: 'power1.out', clearProps: 'opacity' });
  } else if (kind === 'view') {
    gsap.from(el, { opacity: 0, duration: 0.3, ease: 'power1.out', clearProps: 'opacity' });
    const lists = el.matches('[data-motion-list]') ? [el] : [...el.querySelectorAll('[data-motion-list]')];
    for (const list of lists) rise([...list.children]);
  } else {
    openUp(el as HTMLElement);
  }
}

function ghostOf(el: Element): HTMLElement {
  const ghost = el.cloneNode(true) as HTMLElement;
  // A copied canvas is empty, and a copied video would load its file again.
  const from = el.querySelectorAll<HTMLCanvasElement | HTMLVideoElement>('canvas, video');
  ghost.querySelectorAll<HTMLElement>('canvas, video').forEach((to, i) => {
    const src = from[i];
    if (src instanceof HTMLCanvasElement) {
      if (src.width && src.height) (to as HTMLCanvasElement).getContext('2d')?.drawImage(src, 0, 0);
    } else {
      to.removeAttribute('src');
    }
  });
  for (const n of [ghost, ...ghost.querySelectorAll('*')]) {
    for (const a of ['id', 'role', 'aria-label', 'data-motion']) n.removeAttribute(a);
  }
  ghost.dataset.ghost = '';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  ghost.style.pointerEvents = 'none';
  return ghost;
}

function leave(el: Element, kind: string, parent: Node, before: Node | null) {
  if (kind === 'view' || kind === 'grow') return;
  const inner = el.matches('[data-motion]') ? el : el.querySelector('[data-motion]')!;
  gsap.killTweensOf(inner);
  const ghost = ghostOf(el);
  parent.insertBefore(ghost, before?.parentNode === parent ? before : null);
  const target = inner === el ? ghost : ghost.firstElementChild!;
  const done = { duration: 0.16, ease: OUT, opacity: 0, onComplete: () => ghost.remove() };
  if (kind === 'dialog') {
    gsap.fromTo(target, { xPercent: -50, yPercent: -50, x: 0, y: 0 }, { ...done, y: 8, scale: 0.97 });
  } else if (kind === 'pop') {
    gsap.to(target, { ...done, duration: 0.12, scale: 0.97 });
  } else if (kind === 'open') {
    ghost.style.overflow = 'hidden';
    gsap.to(target, {
      ...done,
      duration: 0.24,
      ease: 'power2.inOut',
      height: 0,
      minHeight: 0,
      paddingTop: 0,
      paddingBottom: 0,
      marginTop: 0,
      marginBottom: -gapOf(ghost),
    });
  } else {
    gsap.to(target, done);
  }
}

/** The tick of a chosen button pushes its label aside instead of making it jump. */
function tick(svg: SVGElement, button: Element) {
  gsap.from(svg, {
    width: 0,
    marginRight: -(parseFloat(getComputedStyle(button).columnGap) || 0),
    scale: 0,
    duration: 0.25,
    ease: IN,
    clearProps: 'width,marginRight,transform',
  });
}

/** Menus and popovers come inside a wrapper that places them. */
const moving = (n: Node): Element | null => {
  if (!(n instanceof Element) || n.hasAttribute('data-ghost')) return null;
  if (n.matches('[data-motion]')) return n;
  return n.matches('[data-radix-popper-content-wrapper]') ? n.querySelector('[data-motion]') : null;
};

function changed(list: MutationRecord[]) {
  if (still()) return;
  const opened = new Map<Node, HTMLElement[]>();
  for (const m of list) {
    for (const n of m.addedNodes) {
      if (!n.isConnected) continue;
      const el = moving(n) as HTMLElement | null;
      if (el) {
        const kind = el.dataset.motion!;
        if (kind === 'open') opened.set(m.target, [...(opened.get(m.target) ?? []), el]);
        else enter(el, kind);
      } else if (n instanceof SVGElement && n.matches('button.on > .lucide-check')) {
        tick(n, n.parentElement!);
      }
    }
    // Whatever goes along with its surroundings, or only changes place, does not need a goodbye.
    const gone = [...m.removedNodes].filter((n) => !n.isConnected && moving(n));
    if (gone.length === 1 && m.target.isConnected) {
      leave(gone[0] as Element, (moving(gone[0]!) as HTMLElement).dataset.motion!, m.target, m.nextSibling);
    }
  }
  for (const els of opened.values()) {
    if (els.length === 1) openUp(els[0]!);
    else rise(els);
  }
}

/** Buttons give way a little under the mouse. Not those that open a menu, which is placed by where they are. */
function press(e: PointerEvent) {
  const b = (e.target as Element).closest?.<HTMLElement>('button');
  if (!b || b.matches(':disabled, [aria-haspopup], [data-no-press], [role="combobox"]') || b.style.transform || still()) return;
  gsap.to(b, { scale: 0.96, duration: 0.09, ease: 'power2.out', overwrite: 'auto' });
  const back = () => {
    window.removeEventListener('pointerup', back, true);
    window.removeEventListener('pointercancel', back, true);
    gsap.to(b, { scale: 1, duration: 0.35, ease: 'back.out(3)', overwrite: 'auto', clearProps: 'transform' });
  };
  window.addEventListener('pointerup', back, true);
  window.addEventListener('pointercancel', back, true);
}

export function startMotion({ buttons }: { buttons: boolean }): void {
  new MutationObserver(changed).observe(document.body, { childList: true, subtree: true });
  if (buttons) window.addEventListener('pointerdown', press, true);
}

/** From where an element is now to these values, or straight there for whoever turned animations off. */
export function glide(el: Element | null, to: gsap.TweenVars, jump = false): void {
  if (!el) return;
  if (jump || still()) {
    gsap.killTweensOf(el);
    gsap.set(el, to);
  } else gsap.to(el, { duration: 0.28, ease: IN, overwrite: 'auto', ...to });
}

export { gsap };
