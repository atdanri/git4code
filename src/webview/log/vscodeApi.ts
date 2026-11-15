import type { LogFilters, LogFromWebview } from '../../shared/logProtocol';
import type { DatePreset } from './filterPopups';
import type { LayoutState } from './layout';

/** What the log keeps across reloads of the webview. */
export interface PersistedState extends LayoutState {
  filters: LogFilters;
  /** SmartSort */
  topoOrder?: boolean;
  datePreset?: DatePreset;
}

interface VsCodeApi {
  postMessage(message: LogFromWebview): void;
  getState(): Partial<PersistedState> | undefined;
  setState(state: PersistedState): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

/** The connection to the extension; can only be acquired once per webview. */
export const vscode = acquireVsCodeApi();

/** The state saved by the previous instance of the webview. */
export const saved: Partial<PersistedState> = vscode.getState() ?? {};
