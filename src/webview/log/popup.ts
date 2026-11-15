import { byId, element } from '../dom';

/** The one popup of the log: the menus of the filters and of the columns. */
const popup = byId('popup', HTMLDivElement);

export function isPopupOpen(): boolean {
  return !popup.hidden;
}

export function closePopup(): void {
  popup.hidden = true;
  popup.replaceChildren();
}

/** Opens the popup below the anchor, kept within the window, and focuses its first input or item. */
export function openPopup(anchor: HTMLElement, content: HTMLElement[]): void {
  popup.replaceChildren(...content);
  popup.hidden = false;
  const rect = anchor.getBoundingClientRect();
  popup.style.top = `${rect.bottom + 2}px`;
  popup.style.maxHeight = `${Math.max(80, window.innerHeight - rect.bottom - 8)}px`;
  popup.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 4))}px`;
  popup.querySelector<HTMLElement>('input, button')?.focus();
}

/** An entry of the popup; choosing it closes the popup and runs the action. */
export function popupItem(label: string, action: () => void, icon?: HTMLElement): HTMLButtonElement {
  const item = element('button', 'popup-item');
  if (icon) {
    item.append(icon);
  }
  item.append(element('span', undefined, label));
  item.addEventListener('click', () => {
    closePopup();
    action();
  });
  return item;
}

/**
 * Closes the popup on Escape and on a click outside of it. `openers` selects the elements that open
 * the popup; clicks on them toggle it themselves.
 */
export function closePopupWhenLeft(openers: string): void {
  document.addEventListener('mousedown', (event) => {
    if (isPopupOpen() && event.target instanceof Element && !event.target.closest(`.popup, ${openers}`)) {
      closePopup();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isPopupOpen()) {
      closePopup();
    }
  });
}
