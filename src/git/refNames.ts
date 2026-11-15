import { BranchStrings } from '../strings';
import { runGit, type GitSource } from './exec';

/**
 * What git does not allow in a branch or tag name (see `git check-ref-format`): whitespace, control characters
 * and the characters ~ ^ : ? * [ \, the sequences .. // and @{, a component that starts with a dot or ends
 * with .lock, a leading - or /, and a trailing / or dot. A leading dash would also be read as an option.
 */
const INVALID_REF_NAME = /[\s\x00-\x1f\x7f~^:?*[\\]|\.\.|\/\/|@\{|(^|\/)\.|\.lock(\/|$)|^[-/]|[/.]$/;

/** Whether git accepts the name as the name of a branch or tag. */
export function isValidRefName(name: string): boolean {
  return name !== '' && name !== '@' && !INVALID_REF_NAME.test(name);
}

/** The names of the local branches or of the tags of a repository. */
export async function refNames(source: GitSource, kind: 'heads' | 'tags'): Promise<Set<string>> {
  const output = await runGit(source, ['for-each-ref', '--format=%(refname:lstrip=2)', `refs/${kind}`]);
  return new Set(output.split('\n').filter((name) => name !== ''));
}

/** The validation message for a new tag name, or undefined if it is fine. */
export function validateTagName(input: string, existing: ReadonlySet<string> = new Set()): string | undefined {
  const name = input.trim();
  if (!isValidRefName(name)) {
    return BranchStrings.errorTagInvalid;
  }
  return existing.has(name) ? BranchStrings.errorTagExists(name) : undefined;
}

/**
 * The validation message for a new branch name, or undefined if it is fine.
 * `existing` are the names of the local branches; `unchanged` is the current name when a branch is renamed.
 */
export function validateBranchName(
  input: string,
  existing: ReadonlySet<string> = new Set(),
  unchanged?: string,
): string | undefined {
  const name = input.trim();
  if (name === '') {
    return BranchStrings.errorNameEmpty;
  }
  if (name === 'HEAD') {
    return BranchStrings.errorNameHead;
  }
  if (!isValidRefName(name)) {
    return BranchStrings.errorNameInvalid(name);
  }
  return name !== unchanged && existing.has(name) ? BranchStrings.errorNameExists(name) : undefined;
}
