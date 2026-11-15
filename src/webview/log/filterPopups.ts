/** The contents of the popups of the branch, user and date filters. */
import { fullRefName, type LogRef } from '../../shared/logProtocol';
import { Strings } from '../../strings';
import { codicon, element } from '../dom';
import { closePopup, popupItem } from './popup';

export type DatePreset = 'day' | 'week';

/** HEAD and all branches and tags, with a search field; Enter takes the first match. */
export function branchPopup(refs: readonly LogRef[], pick: (fullName: string) => void): HTMLElement[] {
  const search = element('input', 'popup-input');
  search.type = 'text';
  search.placeholder = Strings.logBranchSearchPlaceholder;
  const items = element('div', 'popup-items');
  const all: LogRef[] = [{ kind: 'head', name: 'HEAD' }, ...refs];
  const render = (): void => {
    const query = search.value.trim().toLowerCase();
    items.replaceChildren(
      ...all
        .filter((ref) => ref.name.toLowerCase().includes(query))
        // A popup with thousands of entries would be slow to open; the search narrows it down.
        .slice(0, 200)
        .map((ref) =>
          popupItem(
            ref.name,
            () => {
              pick(fullRefName(ref));
            },
            codicon(ref.kind === 'tag' ? 'tag' : 'git-branch', `ref-${ref.current ? 'current' : ref.kind}`),
          ),
        ),
    );
  };
  search.addEventListener('input', render);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      items.querySelector<HTMLElement>('.popup-item')?.click();
    }
  });
  render();
  return [search, items];
}

/** "me" (the configured user.name) and a field for any author name. */
export function userPopup(me: string, current: string, setUser: (user: string) => void): HTMLElement[] {
  const input = element('input', 'popup-input');
  input.type = 'text';
  input.placeholder = Strings.logUserPlaceholder;
  input.value = current === me ? '' : current;
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      closePopup();
      setUser(input.value.trim());
    }
  });
  const meItem =
    me === ''
      ? []
      : [
          popupItem(Strings.logUserMe, () => {
            setUser(me);
          }),
        ];
  return [...meItem, input];
}

/** The value of a date input (`yyyy-mm-dd`, local time) for a time in milliseconds. */
function dateInputValue(time: number | undefined): string {
  if (time === undefined) {
    return '';
  }
  const date = new Date(time);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export interface DateFilter {
  since?: number;
  until?: number;
  preset?: DatePreset;
}

/** The presets "Last 24 hours" and "Last 7 days", and a range of whole days. */
export function datePopup(current: DateFilter, apply: (filter: DateFilter) => void): HTMLElement[] {
  const field = (label: string, time: number | undefined): [HTMLElement, HTMLInputElement] => {
    const input = element('input', 'popup-input');
    input.type = 'date';
    input.value = current.preset ? '' : dateInputValue(time);
    const wrapper = element('label', 'popup-field', label);
    wrapper.append(input);
    return [wrapper, input];
  };
  const [sinceField, sinceInput] = field(Strings.logDateSince, current.since);
  const [untilField, untilInput] = field(Strings.logDateUntil, current.until);
  const ok = element('button', 'popup-button', 'OK');
  ok.addEventListener('click', () => {
    closePopup();
    // Whole days in local time: from the start of the first to the end of the last day.
    const time = (value: string, end: boolean): number | undefined =>
      value === '' ? undefined : new Date(`${value}T${end ? '23:59:59' : '00:00:00'}`).getTime();
    apply({ since: time(sinceInput.value, false), until: time(untilInput.value, true) });
  });
  return [
    popupItem(Strings.logDateLastDay, () => {
      apply({ preset: 'day' });
    }),
    popupItem(Strings.logDateLastWeek, () => {
      apply({ preset: 'week' });
    }),
    element('div', 'popup-separator'),
    sinceField,
    untilField,
    ok,
  ];
}
