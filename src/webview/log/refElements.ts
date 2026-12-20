import type { LogRef } from '../../shared/logProtocol';
import { compactRefLabels, refLabels, type RefLabel, type UpstreamOf } from '../../shared/refLabels';
import { Strings } from '../../strings';
import { codicon, element } from '../dom';

/** The label elements for the refs of a commit. */
/** The icon of a label: a warning for a detached HEAD (LabelPainter), a tag, or a branch. */
function iconOf(kind: RefLabel['kind']): string {
  return kind === 'detached' ? 'warning' : kind === 'tag' ? 'tag' : 'git-branch';
}

export function refElements(refs: readonly LogRef[], upstreamOf?: UpstreamOf): HTMLElement[] {
  return refLabels(refs, upstreamOf).map((label) => {
    const result = element('span', `ref ref-${label.kind}`);
    const name = element('span', 'ref-name', label.text);
    if (label.short !== undefined) {
      name.dataset.short = label.short;
    }
    result.title = label.kind === 'detached' ? Strings.logDetachedHeadTooltip : label.text;
    result.append(codicon(iconOf(label.kind)), name);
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

/** The labels of a row in the commit table: the compact references view of the original. */
export function compactRefElements(refs: readonly LogRef[], upstreamOf?: UpstreamOf): HTMLElement[] {
  return compactRefLabels(refs, upstreamOf).map((label) => {
    const result = element('span', `ref ref-${label.kind}`);
    result.title =
      label.kind === 'detached' ? Strings.logDetachedHeadTooltip : label.all.map((each) => each.text).join(', ');
    // Several icons overlap a little, as the stacked tags of LabelIcon.
    const icons = element('span', 'ref-icons');
    icons.append(...label.icons.map((kind) => codicon(iconOf(kind), `ref-${kind}`)));
    result.append(icons);
    if (label.text !== '') {
      const name = element('span', 'ref-name', label.text);
      if (label.short !== undefined) {
        name.dataset.short = label.short;
      }
      result.append(name);
    }
    return result;
  });
}
