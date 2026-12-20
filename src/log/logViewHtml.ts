import { BranchStrings, Strings } from '../strings';
import { escapeHtml, iconButton } from '../util/webviewHtml';

/** A filter of the toolbar: a button that opens its popup and a button that clears it. */
function filter(id: string, label: string): string {
  return `
    <span class="filter" id="${id}">
      <button class="filter-button">
        <span class="filter-label">${escapeHtml(label)}</span><span class="codicon codicon-chevron-down"></span>
      </button>
      <button class="filter-clear" title="${Strings.logFilterClear}" aria-label="${Strings.logFilterClear}" hidden>
        <span class="codicon codicon-close"></span>
      </button>
    </span>`;
}

/**
 * The markup of the log; the webview script (src/webview/log) fills it.
 * `tabId` identifies the log for the commands of its context menus.
 */
export function logViewBody(tabId: string): string {
  // Context menu commands get the id of this log through the context of the root element.
  return `
  <div class="log-root${tabId === 'main' ? '' : ' in-editor'}" data-vscode-context='${JSON.stringify({ logTab: tabId })}'>
  <div class="branches" id="branchesPane">
    <div class="branch-toolbar" role="toolbar">
      ${iconButton('branchNew', 'add', BranchStrings.newBranch)}
      ${iconButton('branchActions', 'ellipsis', Strings.logBranchActions)}
      ${iconButton('branchFetch', 'repo-fetch', BranchStrings.fetch)}
      ${iconButton('branchFavorite', 'star-empty', BranchStrings.toggleFavorite)}
      ${iconButton('branchExpandAll', 'expand-all', Strings.expandAll)}
      ${iconButton('branchCollapseAll', 'collapse-all', Strings.collapseAll)}
    </div>
    <div class="branch-content">
      <div class="search">
        <span class="codicon codicon-search"></span>
        <input id="branchSearch" type="text" placeholder="${Strings.logBranchSearchPlaceholder}" aria-label="${Strings.logBranchSearchPlaceholder}" spellcheck="false">
      </div>
      <div id="branchTree" class="tree" tabindex="0" role="tree"></div>
    </div>
  </div>
  <div class="splitter" data-pane="branchesPane" data-direction="1"></div>
  <div class="main">
    <div class="toolbar" role="toolbar">
      <div class="search text-filter" title="${Strings.logTextFilterTooltip}">
        <span class="codicon codicon-search"></span>
        <input id="textFilter" type="text" placeholder="${Strings.logTextFilterPlaceholder}" aria-label="${Strings.logTextFilterPlaceholder}" spellcheck="false">
        ${iconButton('regex', 'regex', Strings.logRegex)}
        ${iconButton('matchCase', 'case-sensitive', Strings.logMatchCase)}
      </div>
      ${filter('branchFilter', Strings.logBranchFilter)}
      ${filter('userFilter', Strings.logUserFilter)}
      ${filter('dateFilter', Strings.logDateFilter)}
      ${filter('pathsFilter', Strings.logPathsFilter)}
      ${filter('rootFilter', Strings.logRootFilter)}
      <span class="spacer"></span>
      ${iconButton('columnsButton', 'eye', Strings.logShowColumns)}
      ${iconButton('refresh', 'refresh', Strings.refresh)}
      ${iconButton('smartSort', 'sort-precedence', Strings.logSmartSort)}
      ${iconButton('goToRef', 'search', Strings.logGoToRef)}
    </div>
    <div id="list" class="list" tabindex="0" role="listbox">
      <div id="columns" class="columns">
        <span class="col-subject">${Strings.logColumnSubject}</span>
        <span class="col-author"><span class="col-resize" data-column="author"></span>${Strings.columnAuthor}</span>
        <span class="col-date"><span class="col-resize" data-column="date"></span>${Strings.columnDate}</span>
        <span class="col-hash"><span class="col-resize" data-column="hash"></span>${Strings.logColumnHash}</span>
      </div>
      <div id="rows" class="rows"></div>
      <div id="status" class="status"></div>
    </div>
  </div>
  <div class="splitter" data-pane="detailsPane" data-direction="-1"></div>
  <div class="details" id="detailsPane">
    <div id="files" class="tree files" tabindex="0" role="tree"></div>
    <div id="commitDetails" class="commit-details" aria-label="${Strings.logCommitDetails}"></div>
  </div>
  <div id="popup" class="popup" hidden></div>
  </div>`;
}
