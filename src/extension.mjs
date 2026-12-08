import vscode from 'vscode';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createService, dispatch } from './service.mjs';

export function activate(context) {
  const service = createService();
  let currentView;
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('open-token.dashboard', {
    async resolveWebviewView(view) {
      currentView = view;
      const nonce = randomUUID();
      view.webview.options = { enableScripts: true, localResourceRoots: [] };
      const message = view.webview.onDidReceiveMessage(async ({ action, request, input }) => {
        if (action === 'open') {
          if (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull\/\d+|commit\/[a-f\d]{40})$/i.test(input?.url ?? '')) {
            await vscode.env.openExternal(vscode.Uri.parse(input.url));
          }
          return;
        }
        try { await view.webview.postMessage({ request, result: await dispatch(service, action, input) }); }
        catch (error) { await view.webview.postMessage({ request, error: error.message }); }
      });
      view.onDidDispose(() => { message.dispose(); if (currentView === view) currentView = null; });
      const html = await readFile(join(context.extensionPath, 'dashboard.html'), 'utf8');
      view.webview.html = html.replace('<script>', `<script nonce="${nonce}">`).replace('<title>', `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; script-src 'nonce-${nonce}'"><title>`);
    },
  }));

  context.subscriptions.push(vscode.commands.registerCommand('open-token.complete', async () => {
    const title = await vscode.window.showInputBox({ prompt: 'Name the completed task', validateInput: (value) => value.trim() ? undefined : 'Enter a task name.' });
    if (!title) return;
    const repo = await vscode.window.showInputBox({ prompt: 'GitHub repository (owner/repo), if applicable' });
    if (repo == null) return;
    const settings = await service.readSettings();
    const id = randomUUID();
    try {
      await service.ingest([{ source: 'VS Code', id, taskId: id, type: 'completed', at: new Date().toISOString(), engineer: settings.localEngineer, title, repository: repo }]);
      await currentView?.webview.postMessage({ event: 'refresh' });
      void vscode.window.showInformationMessage('OpenToken recorded the completed task.');
    } catch (error) { void vscode.window.showErrorMessage(error.message); }
  }));
}
