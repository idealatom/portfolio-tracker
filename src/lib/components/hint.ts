import type { Attachment } from 'svelte/attachments';

/**
 * A short hint shown above an element on hover or keyboard focus: `{@attach hint(text)}` replaces a native `title`.
 * One bubble serves every hint. It opens as a popover, so it sits in the top layer above open dialogs too. Screen readers
 * get the text as the element's description, unless it only repeats the element's name.
 */
export function hint(text: string | null | undefined): Attachment<HTMLElement> {
  return (element) => {
    if (text) texts.set(element, text);
    else texts.delete(element);
    describe(element, text);
    if (!listening.has(element)) listen(element);
    if (owner === element) text ? show(element) : hide();
    // A changed text runs this again on the same element; only a removed element is cleaned up.
    return () => queueMicrotask(() => {
      if (element.isConnected) return;
      if (owner === element) hide();
      describe(element, null);
    });
  };
}

const SHOW_DELAY_MS = 200;
/** Moving straight from one hinted element to the next shows its hint at once. */
const SKIP_DELAY_MS = 400;
const GAP = 6;
const EDGE = 8;

const texts = new WeakMap<HTMLElement, string>();
const listening = new WeakSet<HTMLElement>();
const descriptions = new WeakMap<HTMLElement, HTMLElement>();
let bubble: HTMLElement | undefined;
let descriptionList: HTMLElement | undefined;
let owner: HTMLElement | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let hiddenAt = 0;
let count = 0;

function listen(element: HTMLElement) {
  listening.add(element);
  element.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') schedule(element); });
  element.addEventListener('pointerleave', () => leave(element));
  element.addEventListener('pointerdown', () => leave(element));
  element.addEventListener('focusin', () => { if (element.matches(':focus-visible, :has(:focus-visible)')) show(element); });
  element.addEventListener('focusout', () => leave(element));
}

function schedule(element: HTMLElement) {
  clearTimeout(timer);
  if (Date.now() - hiddenAt < SKIP_DELAY_MS) show(element);
  else timer = setTimeout(() => show(element), SHOW_DELAY_MS);
}

function leave(element: HTMLElement) {
  clearTimeout(timer);
  if (owner === element) hide();
}

function show(element: HTMLElement) {
  clearTimeout(timer);
  const text = texts.get(element);
  if (!text || !element.isConnected) return;
  const view = bubbleElement();
  owner = element;
  view.textContent = text;
  // Measured at the corner first, so the last position does not squeeze the new text.
  view.style.top = view.style.left = '0px';
  // Reopening puts the bubble above a dialog opened since it last showed.
  if (view.matches(':popover-open')) view.hidePopover();
  view.showPopover();
  const anchor = element.getBoundingClientRect();
  const above = anchor.top - view.offsetHeight - GAP;
  view.style.top = `${above >= EDGE ? above : anchor.bottom + GAP}px`;
  view.style.left = `${Math.max(EDGE, Math.min(anchor.left + anchor.width / 2 - view.offsetWidth / 2, innerWidth - view.offsetWidth - EDGE))}px`;
}

function hide() {
  clearTimeout(timer);
  if (!owner) return;
  owner = undefined;
  hiddenAt = Date.now();
  if (bubble?.matches(':popover-open')) bubble.hidePopover();
}

function bubbleElement() {
  if (bubble) return bubble;
  bubble = document.createElement('div');
  bubble.className = 'hint';
  bubble.popover = 'manual';
  // Screen readers read the description on the element itself, not this copy.
  bubble.ariaHidden = 'true';
  document.body.append(bubble);
  addEventListener('scroll', hide, { capture: true, passive: true });
  addEventListener('keydown', (event) => { if (event.key === 'Escape') hide(); });
  return bubble;
}

function describe(element: HTMLElement, text: string | null | undefined) {
  const repeatsName = !!text && [element.getAttribute('aria-label'), element.textContent].some(name => name?.trim() === text.trim());
  let description = descriptions.get(element);
  if (!text || repeatsName) {
    if (!description) return;
    const rest = (element.getAttribute('aria-describedby') ?? '').split(' ').filter(id => id && id !== description!.id);
    if (rest.length) element.setAttribute('aria-describedby', rest.join(' '));
    else element.removeAttribute('aria-describedby');
    description.remove();
    descriptions.delete(element);
    return;
  }
  if (!description) {
    descriptionList ??= Object.assign(document.body.appendChild(document.createElement('div')), { hidden: true });
    description = descriptionList.appendChild(document.createElement('span'));
    description.id = `hint-${++count}`;
    descriptions.set(element, description);
    const ids = (element.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
    element.setAttribute('aria-describedby', [...ids, description.id].join(' '));
  }
  description.textContent = text;
}
