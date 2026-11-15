import type { LogRef } from '../../shared/logProtocol';
import { refLabels } from '../../shared/refLabels';
import { codicon, element } from '../dom';

/** The label elements for the refs of a commit. */
export function refElements(refs: readonly LogRef[]): HTMLElement[] {
  return refLabels(refs).map((label) => {
    const result = element('span', `ref ref-${label.kind}`);
    const name = element('span', 'ref-name', label.text);
    if (label.short !== undefined) {
      name.dataset.short = label.short;
    }
    result.title = label.text;
    result.append(codicon(label.kind === 'tag' ? 'tag' : 'git-branch'), name);
    return result;
  });
}

/**
 * Shortens the labels below `container` that do not fit to their short form, as the original does
 * with a remote branch: `../feature/x`. Needs the labels to be in the document, laid out.
 */
export function fitRefLabels(container: HTMLElement): void {
  for (const name of container.querySelectorAll<HTMLElement>('.ref-name[data-short]')) {
    if (name.scrollWidth > name.clientWidth && name.dataset.short !== undefined) {
      name.textContent = name.dataset.short;
    }
  }
}
