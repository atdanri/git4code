import * as vscode from 'vscode';

/** The branches that are favorites without being marked (GitBranchManager.getDefaultBranchNames). */
const DEFAULT_FAVORITES = [
  'refs/heads/master',
  'refs/heads/main',
  'refs/remotes/origin/master',
  'refs/remotes/origin/main',
];

const STATE_KEY = 'git4code.favoriteBranches';

interface FavoriteState {
  /** Full ref names marked as favorite. */
  marked: string[];
  /** Default favorites the user unmarked. */
  unmarked: string[];
}

/**
 * Favorite branches (DvcsBranchManager): master and main, locally and on origin, plus what the user marks.
 * They carry a star and come right after the current branch in the branches tree and the branches popup.
 * Stored per workspace by full ref name, for all its repositories.
 */
export class FavoriteBranches implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private memento: vscode.Memento | undefined;

  attach(memento: vscode.Memento): void {
    this.memento = memento;
  }

  dispose(): void {
    this.changed.dispose();
  }

  private get state(): FavoriteState {
    return this.memento?.get<FavoriteState>(STATE_KEY) ?? { marked: [], unmarked: [] };
  }

  /** `ref`: full ref name, `refs/heads/main`. */
  isFavorite(ref: string): boolean {
    const { marked, unmarked } = this.state;
    return marked.includes(ref) || (DEFAULT_FAVORITES.includes(ref) && !unmarked.includes(ref));
  }

  /** Git.Branches.MarkAsFavorite / UnmarkAsFavorite. */
  async toggle(ref: string): Promise<void> {
    const { marked, unmarked } = this.state;
    const favorite = this.isFavorite(ref);
    const next: FavoriteState = DEFAULT_FAVORITES.includes(ref)
      ? {
          marked: marked.filter((other) => other !== ref),
          unmarked: favorite ? [...unmarked, ref] : unmarked.filter((other) => other !== ref),
        }
      : { marked: favorite ? marked.filter((other) => other !== ref) : [...marked, ref], unmarked };
    await this.memento?.update(STATE_KEY, next);
    this.changed.fire();
  }
}

export const favoriteBranches = new FavoriteBranches();
