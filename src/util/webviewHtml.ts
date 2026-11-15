import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

/** Folder of the bundled webview scripts and styles; the only folder a webview may load from. */
export function webviewRoot(extensionUri: vscode.Uri): vscode.Uri {
  return vscode.Uri.joinPath(extensionUri, 'dist', 'webview');
}

export function webviewOptions(extensionUri: vscode.Uri): vscode.WebviewOptions {
  return { enableScripts: true, localResourceRoots: [webviewRoot(extensionUri)] };
}

/** Escapes text for use in HTML content and attribute values. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * The HTML document of a webview: strict Content Security Policy, the bundle `<name>.css` and `<name>.js`
 * from dist/webview, and the given body markup.
 */
export function webviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri, name: string, body: string): string {
  const nonce = randomBytes(16).toString('base64');
  const root = webviewRoot(extensionUri);
  const script = webview.asWebviewUri(vscode.Uri.joinPath(root, `${name}.js`)).toString();
  const style = webview.asWebviewUri(vscode.Uri.joinPath(root, `${name}.css`)).toString();
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${style}">
</head>
<body>
${body}
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}

export function iconButton(id: string, icon: string, title: string): string {
  const label = escapeHtml(title);
  return `<button id="${id}" class="icon-button" title="${label}" aria-label="${label}"><span class="codicon codicon-${icon}"></span></button>`;
}
