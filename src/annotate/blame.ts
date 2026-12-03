import { execGit } from '../git/exec';

export interface BlameCommit {
  hash: string;
  author: string;
  /** Without the angle brackets. */
  authorMail: string;
  /** Seconds since the epoch. */
  authorTime: number;
  summary: string;
  /** Path of the file in that commit, relative to the repository root. */
  filename: string;
  previousHash?: string;
  previousFilename?: string;
}

export interface Blame {
  commits: Map<string, BlameCommit>;
  /** Commit hash per line of the file (index 0 = line 1). */
  lines: string[];
}

/** Lines that are not committed yet are attributed to an all-zero hash. */
export function isUncommitted(hash: string): boolean {
  return /^0+$/.test(hash);
}

/** Parses the output of `git blame --porcelain`. */
export function parseBlame(output: string): Blame {
  const blame: Blame = { commits: new Map(), lines: [] };
  let current: BlameCommit | undefined;
  for (const line of output.split('\n')) {
    if (line.startsWith('\t')) {
      continue; // content of the line
    }
    const header = /^([0-9a-f]{40,64}) \d+ (\d+)/.exec(line);
    if (header) {
      const hash = header[1] ?? '';
      current = blame.commits.get(hash);
      if (!current) {
        current = { hash, author: '', authorMail: '', authorTime: 0, summary: '', filename: '' };
        blame.commits.set(hash, current);
      }
      blame.lines[Number(header[2]) - 1] = hash;
      continue;
    }
    if (!current) {
      continue;
    }
    const space = line.indexOf(' ');
    const key = space < 0 ? line : line.slice(0, space);
    const value = space < 0 ? '' : line.slice(space + 1);
    switch (key) {
      case 'author':
        current.author = value;
        break;
      case 'author-mail':
        current.authorMail = value.replace(/^<|>$/g, '');
        break;
      case 'author-time':
        current.authorTime = Number(value);
        break;
      case 'summary':
        current.summary = value;
        break;
      case 'filename':
        current.filename = value;
        break;
      case 'previous': {
        const separator = value.indexOf(' ');
        current.previousHash = value.slice(0, separator);
        current.previousFilename = value.slice(separator + 1);
        break;
      }
    }
  }
  return blame;
}

export interface BlameRequest {
  gitPath: string;
  root: string;
  /** Path relative to the repository root, with forward slashes. */
  path: string;
  /**
   * Text of the file as git would read it from disk (encoding and BOM of the file); lines that differ from HEAD
   * are reported as not committed. Undefined: the file in the working tree.
   */
  contents?: string | Uint8Array;
  /** Blames the file as of this revision instead of the working tree or the given text. */
  revision?: string;
  signal?: AbortSignal;
  options?: BlameOptions;
}

/** Options of the original (Annotate > Options): defaults as there. */
export interface BlameOptions {
  /** -w, default true */
  ignoreWhitespace?: boolean;
  /** -M: lines moved within the file keep their commit, default false */
  detectMovementsWithinFile?: boolean;
  /** -C: also lines moved or copied from other files of the same commit, default false */
  detectMovementsAcrossFiles?: boolean;
}

/**
 * Blames a file: as of a revision, as given in `contents`, or as it is in the working tree. Like the original
 * (GitAnnotationProvider) whitespace changes are ignored (-w) and movement detection (-M / -C) is off unless the
 * options say otherwise.
 */
export async function blameFile(request: BlameRequest): Promise<Blame> {
  const output = await execGit(
    request.gitPath,
    [
      'blame',
      '--porcelain',
      '--encoding=UTF-8',
      ...(request.options?.ignoreWhitespace === false ? [] : ['-w']),
      ...(request.options?.detectMovementsAcrossFiles
        ? ['-C']
        : request.options?.detectMovementsWithinFile
          ? ['-M']
          : []),
      ...(request.revision !== undefined
        ? [request.revision]
        : request.contents !== undefined
          ? ['--contents', '-']
          : []),
      '--',
      request.path,
    ],
    {
      cwd: request.root,
      input: request.revision === undefined ? request.contents : undefined,
      signal: request.signal,
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  return parseBlame(output);
}
