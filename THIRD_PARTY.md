# Third-party material

## IntelliJ IDEA Community Edition (intellij-community)

* Source: https://github.com/JetBrains/intellij-community
* License: Apache License 2.0
* Copyright 2000-present JetBrains s.r.o. and contributors

Git4Code re-implements behavior of the IntelliJ Git plugin ([`plugins/git4idea`](https://github.com/JetBrains/intellij-community/tree/master/plugins/git4idea)) and the VCS platform
(`platform/vcs-api`, `platform/vcs-impl`, `platform/vcs-log`) in TypeScript. No Kotlin/Java code is included.
UI labels in `src/strings.ts` and `package.nls.json` are taken from `GitBundle.properties`,
`VcsBundle.properties` and `VcsLogBundle.properties` so that the UI matches the original. No JetBrains icons or trademarks are included.

## Visual Studio Code

* Source: https://github.com/microsoft/vscode (`extensions/git/src/api/git.d.ts`)
* License: MIT
* Copyright (c) Microsoft Corporation

`src/typings/git.d.ts` is an unmodified copy of the type definitions of the built-in Git extension API.

## Codicons

* Source: https://github.com/microsoft/vscode-codicons (npm package `@vscode/codicons`)
* License: Creative Commons Attribution 4.0 International (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/; the code of the package is MIT
* Copyright (c) Microsoft Corporation

The font `codicon.ttf` is copied unmodified into `dist/webview/`, and its stylesheet `codicon.css` is bundled into the stylesheets of the webviews (log, commit view, push dialog, history for selection). The tree views and commands use the codicons built into VS Code.
