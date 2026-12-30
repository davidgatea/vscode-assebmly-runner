import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { template } from '../../template';

const folder = vscode.workspace.workspaceFolders?.[0].uri.fsPath ?? '';

describe('Assembly Runner inside the tools folder', () => {
  it('uses those tools without asking for a folder', async () => {
    const file = join(folder, 'main.asm');
    writeFileSync(file, template);
    await vscode.window.showTextDocument(vscode.Uri.file(file));
    await vscode.commands.executeCommand('asm.run');
    assert.ok(existsSync(join(folder, 'main.exe')));
  });
});
