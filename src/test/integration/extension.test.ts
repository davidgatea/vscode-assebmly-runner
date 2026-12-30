import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';

const folder = vscode.workspace.workspaceFolders?.[0].uri.fsPath ?? '';

const program = (body: string) => `bits 32
global start
extern exit
import exit msvcrt.dll
segment data use32 class=data
segment code use32 class=code
start:
${body}
  push dword 0
  call [exit]
`;

async function open(name: string, text: string) {
  const file = join(folder, name);
  writeFileSync(file, text);
  const document = await vscode.workspace.openTextDocument(file);
  return vscode.window.showTextDocument(document);
}

function readSettings() {
  const file = process.env.ASM_TEST_SETTINGS ?? '';
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
}

async function waitFor(what: string, check: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out waiting for: ${what}`);
}

/** An assembly program that writes `name` into the workspace folder and then waits forever. */
const waiting = program('.again:\n  jmp .again');

describe('Assembly Runner', () => {
  afterEach(async () => {
    await vscode.commands.executeCommand('asm.stop');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('inserts the template into an empty file, and the template builds', async () => {
    const editor = await open('template.asm', '');
    await vscode.commands.executeCommand('asm.template');
    await waitFor('the template', () => editor.document.getText().includes('global start'));
    await vscode.commands.executeCommand('asm.run');
    assert.deepEqual(vscode.languages.getDiagnostics(editor.document.uri), []);
    assert.ok(existsSync(join(folder, 'template.exe')));
  });

  it('saves the file before it builds', async () => {
    const editor = await open('unsaved.asm', '');
    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), program('  nop')));
    await vscode.commands.executeCommand('asm.run');
    assert.equal(editor.document.isDirty, false);
    assert.ok(existsSync(join(folder, 'unsaved.exe')));
  });

  it('underlines every error, and clears them after a good build', async () => {
    const editor = await open('errors.asm', program('  mov eax,\n  mov ebx,'));
    const { uri } = editor.document;
    await vscode.commands.executeCommand('asm.run');
    assert.deepEqual(
      vscode.languages.getDiagnostics(uri).map((problem) => problem.range.start.line),
      [7, 8],
    );
    await editor.edit((edit) => edit.delete(new vscode.Range(7, 0, 9, 0)));
    await vscode.commands.executeCommand('asm.run');
    assert.deepEqual(vscode.languages.getDiagnostics(uri), []);
  });

  it('explains a linker error', async () => {
    const editor = await open('nostart.asm', 'bits 32\nsegment code\n  nop\n');
    await vscode.commands.executeCommand('asm.run');
    const [problem] = vscode.languages.getDiagnostics(editor.document.uri);
    assert.match(problem.message, /Unresolved external start/);
  });

  it('runs again while the last program is still running', async () => {
    await open('waiting.asm', waiting);
    await vscode.commands.executeCommand('asm.run');
    const exe = join(folder, 'waiting.exe');
    await waitFor('the program to start', () => !canWrite(exe));
    await vscode.commands.executeCommand('asm.run');
    await waitFor('the program to start again', () => !canWrite(exe));
    await vscode.commands.executeCommand('asm.stop');
    assert.ok(canWrite(exe), 'the program is still running after Stop');
  });

  it('uses one terminal for every run', async () => {
    await open('twice.asm', program('  nop'));
    await vscode.commands.executeCommand('asm.run');
    await vscode.commands.executeCommand('asm.run');
    const terminals = vscode.window.terminals.filter((terminal) => terminal.name === 'Assembly');
    assert.equal(terminals.length, 1);
  });

  it('opens OllyDbg, closes it on Stop and then deletes the files it made', async () => {
    await open('debug.asm', waiting);
    void vscode.commands.executeCommand('asm.debug');
    const exe = join(folder, 'debug.exe');
    await waitFor('OllyDbg to load the program', () => existsSync(exe) && !canWrite(exe));
    await vscode.commands.executeCommand('asm.stop');
    for (const extension of ['exe', 'obj', 'lst']) {
      const file = join(folder, `debug.${extension}`);
      await waitFor(`${file} to be deleted`, () => !existsSync(file));
    }
  });

  it('does not write to the user settings, and removes what older versions left there', async () => {
    await open('one.asm', program('  nop'));
    await vscode.commands.executeCommand('asm.run');
    await open('two.txt', 'text');
    await waitFor('the old settings to go', () => {
      const settings = readSettings();
      return !Object.keys(settings).some((name) => name.endsWith('IconInEditorTitleMenu'));
    });
    assert.equal(readSettings()['editor.tabSize'], 3);
  });
});

/** Windows does not allow writing to the .exe file of a running program. */
function canWrite(file: string): boolean {
  try {
    writeFileSync(file, '', { flag: 'r+' });
    return true;
  } catch {
    return false;
  }
}
