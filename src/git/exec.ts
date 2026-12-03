import { execFile } from 'node:child_process';

export class GitExecError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly exitCode: number | string | undefined,
    readonly stderr: string,
    /** Some failures are only reported there, e.g. the conflicts of a merge. */
    readonly stdout = '',
  ) {
    super(stderr.trim() || stdout.trim() || `git ${args.join(' ')} failed (${exitCode ?? 'unknown'})`);
    this.name = 'GitExecError';
  }
}

export interface GitExecOptions {
  /** Repository root (or any directory inside the work tree). */
  cwd: string;
  signal?: AbortSignal;
  /** Upper bound for stdout in bytes. Callers must paginate instead of raising this. */
  maxBuffer?: number;
  /** Written to stdin, e.g. a NUL-separated path list for --pathspec-from-file=-, or the bytes of a file. */
  input?: string | Uint8Array;
  /**
   * Lets git interpret pathspec magic instead of taking paths literally. Only for commands without
   * path arguments that break otherwise: `git stash --include-untracked` leaves the untracked files in place.
   */
  pathspecMagic?: boolean;
  /**
   * Commands git runs instead of an editor: for commit messages and for the todo list of a rebase.
   * Set through the environment, which takes precedence over the configuration of the user.
   */
  editor?: { message?: string; sequence?: string };
  /** Further environment variables, e.g. GIT_INDEX_FILE for work on a temporary index. */
  env?: Readonly<Record<string, string>>;
}

/** The git executable and the repository a git command runs in. */
export interface GitSource {
  gitPath: string;
  /** Repository root. */
  root: string;
}

/** Runs git in a repository; see `execGit`. */
export function runGit(
  source: GitSource,
  args: readonly string[],
  options: Omit<GitExecOptions, 'cwd'> = {},
): Promise<string> {
  return execGit(source.gitPath, args, { ...options, cwd: source.root });
}

/** Arguments that make git read a NUL-separated path list from stdin (see `nulSeparated`). */
export const PATHSPEC_FROM_STDIN = ['--pathspec-from-file=-', '--pathspec-file-nul'] as const;

export function nulSeparated(paths: readonly string[]): string {
  return paths.join('\0');
}

/**
 * Runs git for the cases the vscode.git API does not cover (log with format, blame --porcelain, ...).
 * Arguments are passed as an array and never go through a shell.
 */
export function execGit(gitPath: string, args: readonly string[], options: GitExecOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      gitPath,
      // Stable, machine-readable output regardless of user config. Signatures (log.showSignature) would end up
      // between the fields of a log format; log.follow would turn a log of one path into `--follow` (GitHandler).
      [
        '-c',
        'core.quotepath=false',
        '-c',
        'color.ui=false',
        '-c',
        'log.showSignature=false',
        '-c',
        'log.follow=false',
        ...args,
      ],
      {
        cwd: options.cwd,
        signal: options.signal,
        maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          // Paths are file names, never glob patterns.
          GIT_LITERAL_PATHSPECS: options.pathspecMagic ? '0' : '1',
          LC_ALL: 'C',
          ...(options.editor?.message === undefined ? {} : { GIT_EDITOR: options.editor.message }),
          ...(options.editor?.sequence === undefined ? {} : { GIT_SEQUENCE_EDITOR: options.editor.sequence }),
          ...options.env,
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new GitExecError(args, error.code ?? undefined, stderr, stdout));
        } else {
          resolve(stdout);
        }
      },
    );
    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    }
  });
}
