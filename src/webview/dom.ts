/** Small DOM helpers shared by the webviews. */

/** The element with the id; throws if it is missing or of another type, which is a bug in the markup. */
export function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const found = document.getElementById(id);
  if (!(found instanceof type)) {
    throw new Error(`Missing element #${id}`);
  }
  return found;
}

/** A new element with an optional class and text. */
export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const result = document.createElement(tag);
  if (className) {
    result.className = className;
  }
  if (text !== undefined) {
    result.textContent = text;
  }
  return result;
}

/**
 * Follows a drag that started with `start`: `move` gets the horizontal distance from the start,
 * `end` is called when the mouse button is released. The body carries the class `resizing` meanwhile.
 */
export function dragHorizontally(start: MouseEvent, move: (deltaX: number) => void, end: () => void): void {
  const onMove = (event: MouseEvent): void => {
    move(event.clientX - start.clientX);
  };
  const onUp = (): void => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.classList.remove('resizing');
    end();
  };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  document.body.classList.add('resizing');
  start.preventDefault();
}

/** A codicon (icon font of VS Code), with further classes for its color. */
export function codicon(name: string, className = ''): HTMLElement {
  return element('span', `codicon codicon-${name} ${className}`.trim());
}
