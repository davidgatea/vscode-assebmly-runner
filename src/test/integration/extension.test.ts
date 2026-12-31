import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join } from 'node:path';
import * as vscode from 'vscode';
import { toolsZip } from '../../setup';
import { press, waitUntilAt } from '../debugging';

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

function readSettings(): unknown {
  return JSON.parse(readFileSync(process.env.ASM_TEST_SETTINGS ?? '', 'utf8'));
}

/** Read before the extension starts. */
const settingsAtStart = readSettings();

async function waitFor(what: string, check: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out waiting for: ${what}`);
}

/** A program that never ends. */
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

  it('turns lines into comments and back, in every assembly file', async () => {
    for (const name of ['comment.asm', 'COMMENT2.ASM', 'comment3.nasm']) {
      const { document } = await open(name, 'bits 32\n');
      await vscode.commands.executeCommand('editor.action.commentLine');
      assert.equal(document.lineAt(0).text, '; bits 32', name);
      await vscode.commands.executeCommand('editor.action.commentLine');
      assert.equal(document.lineAt(0).text, 'bits 32', name);
      await document.save();
    }
  });

  it('opens a new program, also when no file is open', async () => {
    for (const command of ['asm.new', 'asm.template']) {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand(command);
      const editor = vscode.window.activeTextEditor;
      assert.equal(editor?.document.languageId, 'nasm32', command);
      assert.match(editor?.document.getText() ?? '', /global start/);
      // The cursor is where the program goes.
      const line = editor?.selection.active.line ?? 0;
      assert.equal(editor?.document.lineAt(line - 1).text, 'start:');
      assert.equal(editor?.selection.active.character, 1, 'it is not in line with the code');
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  it('asks where to save a new program, and then runs it', async () => {
    const names: (string | undefined)[] = [];
    const answers = [undefined, vscode.Uri.file(join(folder, 'example.asm'))];
    const restore = replace(vscode.window, {
      showSaveDialog: (options: vscode.SaveDialogOptions) => {
        names.push(options.defaultUri?.fsPath);
        return Promise.resolve(answers.shift());
      },
    });
    writeFileSync(join(folder, 'main.asm'), '');
    try {
      await vscode.commands.executeCommand('asm.example');
      await vscode.commands.executeCommand('asm.run');
      assert.equal(vscode.window.activeTextEditor?.document.isUntitled, true);
      await vscode.commands.executeCommand('asm.run');
    } finally {
      restore();
      rmSync(join(folder, 'main.asm'));
    }
    assert.equal(names[0]?.toLowerCase(), join(folder, 'main2.asm').toLowerCase());
    const document = vscode.window.activeTextEditor?.document;
    assert.equal(basename(document?.fileName ?? ''), 'example.asm');
    assert.deepEqual(problemsOf('example.asm'), []);
    assert.ok(existsSync(join(folder, 'example.exe')));
    const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs);
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0].isPreview, false, 'the next file replaces it');
  });

  describe('saving a new program', () => {
    const text = '; Școală\n' + program('  nop');
    let restore: (() => void) | undefined;
    let answers: string[];
    /** What the user does while the dialog is open. */
    let meanwhile: () => Promise<unknown>;

    beforeEach(() => {
      answers = [];
      meanwhile = () => Promise.resolve();
      restore = replace(vscode.window, {
        showSaveDialog: async (options: vscode.SaveDialogOptions) => {
          await meanwhile();
          return answers.length > 0
            ? vscode.Uri.file(join(folder, answers.shift() ?? ''))
            : options.defaultUri;
        },
      });
    });
    afterEach(async () => {
      restore?.();
      while (vscode.workspace.textDocuments.some((document) => document.isDirty)) {
        const [dirty] = vscode.workspace.textDocuments.filter((document) => document.isDirty);
        await vscode.window.showTextDocument(dirty);
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      }
    });

    const newProgram = async (content = text) => {
      const document = await vscode.workspace.openTextDocument({ language: 'nasm32', content });
      return vscode.window.showTextDocument(document);
    };
    const tabNames = () =>
      vscode.window.tabGroups.all.flatMap((group) => group.tabs).map((tab) => tab.label);

    it('leaves another file alone that the user opened meanwhile', async () => {
      writeFileSync(join(folder, 'notes.txt'), 'old');
      await newProgram();
      answers = ['saved1.asm'];
      meanwhile = async () => {
        const uri = vscode.Uri.file(join(folder, 'notes.txt'));
        const notes = await vscode.window.showTextDocument(uri, { preview: false });
        await notes.edit((edit) => edit.insert(new vscode.Position(0, 0), 'not saved '));
      };
      await vscode.commands.executeCommand('asm.run');
      const notes = vscode.workspace.textDocuments.find(({ fileName }) =>
        fileName.endsWith('notes.txt'),
      );
      assert.equal(notes?.getText(), 'not saved old');
      assert.deepEqual(tabNames().sort(), ['notes.txt', 'saved1.asm']);
      assert.ok(existsSync(join(folder, 'saved1.exe')));
    });

    it('replaces a file that is open with changes, and one can undo it', async () => {
      const { document } = await open('saved2.asm', 'old');
      const editor = await vscode.window.showTextDocument(document, { preview: false });
      await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'not saved '));
      await newProgram();
      answers = ['saved2.asm'];
      await vscode.commands.executeCommand('asm.run');
      assert.deepEqual(tabNames(), ['saved2.asm']);
      assert.equal(document.getText().replaceAll('\r\n', '\n'), text);
      assert.equal(document.isDirty, false);
      assert.ok(existsSync(join(folder, 'saved2.exe')));
      const saved = document.getText();
      for (let i = 0; i < 20 && document.getText() === saved; i++) {
        // The terminal can still take the focus, and then it gets the undo.
        await vscode.window.showTextDocument(document);
        await vscode.commands.executeCommand('undo');
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.equal(document.getText(), 'not saved old');
    });

    it('keeps the letters when the files have another encoding', async () => {
      const settings = vscode.workspace.getConfiguration('files');
      await settings.update('encoding', 'windows1250', vscode.ConfigurationTarget.Global);
      try {
        await newProgram('; Ţară\n' + program('  nop'));
        answers = ['saved3.asm'];
        await vscode.commands.executeCommand('asm.run');
        assert.equal(vscode.window.activeTextEditor?.document.lineAt(0).text, '; Ţară');
      } finally {
        await settings.update('encoding', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    it('suggests a name whose program does not exist yet', async () => {
      const names = ['main.exe', 'main2.obj', 'main3.asm'];
      names.forEach((name) => writeFileSync(join(folder, name), 'mine'));
      await newProgram();
      await vscode.commands.executeCommand('asm.run');
      assert.deepEqual(tabNames(), ['main4.asm']);
      for (const name of names) {
        assert.equal(readFileSync(join(folder, name), 'utf8'), 'mine');
        rmSync(join(folder, name));
      }
    });

    it('does not ask when the new file has a name already', async () => {
      const uri = vscode.Uri.file(join(folder, 'lab7.asm')).with({ scheme: 'untitled' });
      const editor = await vscode.window.showTextDocument(uri);
      await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), text));
      meanwhile = () => Promise.reject(new Error('it asked'));
      await vscode.commands.executeCommand('asm.run');
      assert.ok(existsSync(join(folder, 'lab7.exe')));
      assert.deepEqual(tabNames(), ['lab7.asm']);
      assert.equal(vscode.window.activeTextEditor?.document.isUntitled, false);
    });
  });

  it('lists the names of a file in the outline', async () => {
    writeFileSync(join(folder, 'macros.inc'), '%macro AGAIN 0\n  loop .next\n%endmacro\n');
    const { document } = await open(
      'outline.asm',
      `%include "macros.inc"\n${program('.next:\n  AGAIN\n.last:\n  ret\nhalf:\n  ret')}`,
    );
    const items = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
      'vscode.executeDocumentSymbolProvider',
      document.uri,
    );
    assert.deepEqual(
      items.map(({ name, children }) => [name, children.map((child) => child.name)]),
      [
        ['start', ['.next', '.last']],
        ['half', []],
      ],
    );
  });

  it('knows that a new file with the template is assembly', async () => {
    const document = await vscode.workspace.openTextDocument({ content: '' });
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('asm.template');
    const changed = vscode.window.activeTextEditor?.document;
    assert.match(changed?.getText() ?? '', /global start/);
    assert.equal(changed?.languageId, 'nasm32');
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  });

  it('adds the missing lines with one click, and the errors go away', async () => {
    const text = program('  push eax\n  call [printf]').replace(/^(extern|import).*\n/gm, '');
    const { document } = await open('missing.asm', text.replaceAll('\n', '\r\n'));
    await vscode.commands.executeCommand('asm.run');
    assert.deepEqual(errorLines(document), ['  call [printf]', '  call [exit]']);
    await fix(document, 'Add "extern printf" and "import printf msvcrt.dll"');
    // The other error is still on its line, which is now lower.
    assert.deepEqual(errorLines(document), ['  call [exit]']);
    await fix(document, 'Add "extern exit" and "import exit msvcrt.dll"');
    assert.deepEqual(errorLines(document), []);
    assert.equal(document.getText().replaceAll('\r\n', '').includes('\n'), false);
    await vscode.commands.executeCommand('asm.run');
    assert.deepEqual(problemsOf('missing.asm'), []);
    assert.ok(existsSync(join(folder, 'missing.exe')));
  });

  it('keeps an error on its line while the user types, until it is solved', async () => {
    const text = program('  nop').replace(/^import.*\n/m, '');
    const editor = await open('typing.asm', text);
    const { document } = editor;
    await vscode.commands.executeCommand('asm.run');
    assert.deepEqual(errorLines(document), ['extern exit']);
    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), '; one\n; two\n'));
    assert.deepEqual(errorLines(document), ['extern exit']);
    await editor.edit((edit) => edit.delete(new vscode.Range(0, 0, 1, 0)));
    assert.deepEqual(errorLines(document), ['extern exit']);
    const [{ range }] = vscode.languages.getDiagnostics(document.uri);
    await editor.edit((edit) => edit.insert(range.start, '; right above\n'));
    assert.deepEqual(errorLines(document), ['extern exit']);
    await editor.edit((edit) =>
      edit.insert(document.lineAt(range.end.line + 1).range.end, '\n; below'),
    );
    assert.deepEqual(errorLines(document), ['extern exit']);
    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'import exit msvcrt.dll\n'));
    assert.deepEqual(errorLines(document), []);
  });

  it('writes the size and the brackets with one click', async () => {
    const text = program('  mov [n], 5\n  push eax\n  call printf')
      .replace('extern exit', 'extern exit, printf\nimport printf msvcrt.dll')
      .replace('segment code', '  n dw 0\nsegment code');
    const { document } = await open('sizes.asm', text);
    await vscode.commands.executeCommand('asm.run');
    assert.deepEqual(errorLines(document), ['  mov [n], 5']);
    await fix(document, 'Write "word [n]"');
    assert.deepEqual(errorLines(document), []);
    assert.match(document.getText(), /\n {2}mov word \[n\], 5\n/);
    await vscode.commands.executeCommand('asm.run');
    assert.deepEqual(errorLines(document), ['  call printf']);
    await fix(document, 'Write "call [printf]"');
    assert.match(document.getText(), /\n {2}call \[printf\]\n/);
    assert.deepEqual(errorLines(document), []);
    await document.save();
  });

  // The runners of GitHub can have the error reports of Windows turned off.
  (process.env.CI ? describe.skip : describe)('when a program crashes', () => {
    it('underlines the line and scrolls to it, until the next run', async () => {
      const editor = await open(
        'crash.asm',
        program(`  mov ecx, 0\n${'  nop\n'.repeat(200)}  div ecx`),
      );
      const { document } = editor;
      const line = 208;
      assert.ok(editor.visibleRanges.every(({ end }) => end.line < line));
      await vscode.commands.executeCommand('asm.run');
      assert.deepEqual(errorLines(document), []);
      await waitFor('the crash', () => errorLines(document).length > 0);
      assert.deepEqual(errorLines(document), ['  div ecx']);
      assert.match(problemsOf('crash.asm')[0], /crashed here\. Division by zero: "ecx" is 0/);
      await waitFor('the line to be visible', () =>
        editor.visibleRanges.some(({ start, end }) => start.line <= line && line <= end.line),
      );
      await editor.edit((edit) => edit.replace(document.lineAt(line).range, '  nop'));
      await vscode.commands.executeCommand('asm.run');
      await new Promise((resolve) => setTimeout(resolve, 4000));
      assert.deepEqual(errorLines(document), []);
    });

    it('does not underline another line when the file has changed', async () => {
      const text = program('  push dword 1500\n  call [Sleep]\n  mov ecx, 0\n  div ecx').replace(
        'extern exit',
        'extern exit, Sleep\nimport Sleep kernel32.dll',
      );
      const editor = await open('changed.asm', text);
      await vscode.commands.executeCommand('asm.run');
      await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), '; one\n; two\n'));
      await new Promise((resolve) => setTimeout(resolve, 6000));
      assert.deepEqual(errorLines(editor.document), []);
      await editor.document.save();
    });
  });

  it('shows help for the word under the mouse', async () => {
    const text = program(
      '  div dword [n] ; mul\n  mov al, 0FFh\n  call twice\n  jmp nowhere',
    ).replace('segment code', '  ; How many.\n  n dd 5\nsegment code');
    const { document } = await open('hover.asm', text);
    assert.match(await hover(document, 'div'), /The program crashes if the divisor is 0/);
    assert.match(await hover(document, '0FFh'), /255/);
    assert.match(await hover(document, '[n]', 1), /; How many\.\nn dd 5\n.*hover\.asm, line 7/s);
    assert.equal(await hover(document, 'mul'), '');
    assert.equal(await hover(document, 'nowhere'), '');
  });

  it('jumps to a name in this file and in another one, also before it is saved', async () => {
    writeFileSync(join(folder, 'jump part.asm'), 'bits 32\n');
    const other = await open('jump part.asm', 'bits 32\n');
    await other.edit((edit) =>
      edit.insert(new vscode.Position(1, 0), 'global far_away\n\nfar_away:\n  ret\n'),
    );
    const text = program('.again:\n  call far_away\n  jmp .again');
    const { document } = await open('jump.asm', text);
    assert.deepEqual(await definition(document, 'jmp .again', 4), ['jump.asm', '.again:']);
    assert.deepEqual(await definition(document, 'far_away'), ['jump part.asm', 'far_away:']);
    assert.equal(await definition(document, 'exit'), undefined);
    await other.document.save();
  });

  it('adds a missing "global" to the other file', async () => {
    const part = join(folder, 'hidden.asm');
    writeFileSync(part, 'bits 32\nsegment code use32 class=code\nhidden:\n  ret\n');
    const text = program('  call hidden').replace('extern exit', 'extern exit, hidden');
    const { document } = await open('usesHidden.asm', text);
    await vscode.commands.executeCommand('asm.run');
    await fix(document, 'Add "global hidden" to hidden.asm');
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('asm.run');
    assert.deepEqual(problemsOf('usesHidden.asm'), []);
    assert.match(readFileSync(part, 'utf8'), /^bits 32\nglobal hidden\n/);
    assert.ok(existsSync(join(folder, 'usesHidden.exe')));
  });

  it('removes the hidden mark of a file with one click, also when it is saved again', async () => {
    const editor = await open('mark.asm', '\ufeff' + program('  nop'));
    const { document } = editor;
    await vscode.commands.executeCommand('asm.run');
    await editor.edit((edit) => edit.insert(document.lineAt(0).range.end, ' ; changed'));
    await fix(document, 'Save as UTF-8 without BOM');
    assert.deepEqual(errorLines(document), []);
    const start = () => readFileSync(document.fileName).toString('latin1').slice(0, 17);
    assert.equal(start(), 'bits 32 ; changed');
    // VS Code needs a moment to see that the file has changed.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await editor.edit((edit) => edit.insert(document.lineAt(0).range.end, ' again'));
    await vscode.commands.executeCommand('asm.run');
    assert.equal(start(), 'bits 32 ; changed');
    assert.deepEqual(problemsOf('mark.asm'), []);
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
    assert.deepEqual(problemsOf('waiting.asm'), []);
    await waitFor('the program to start again', () => !canWrite(exe));
    await vscode.commands.executeCommand('asm.stop');
    assert.ok(canWrite(exe), 'the program is still running after Stop');
  });

  it('builds once when Run is pressed twice quickly', async () => {
    await open('hasty.asm', waiting);
    await Promise.all([
      vscode.commands.executeCommand('asm.run'),
      vscode.commands.executeCommand('asm.run'),
    ]);
    assert.deepEqual(problemsOf('hasty.asm'), []);
    // Stop cannot close a program that has not started yet.
    await waitFor('the program to start', () => !canWrite(join(folder, 'hasty.exe')));
  });

  it('opens one OllyDbg when Debug is pressed twice quickly', async () => {
    await open('double.asm', waiting);
    void vscode.commands.executeCommand('asm.debug');
    void vscode.commands.executeCommand('asm.debug');
    const exe = join(folder, 'double.exe');
    await waitFor('OllyDbg to load the program', () => existsSync(exe) && !canWrite(exe));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(findDebugged('double.exe').length, 1);
    await vscode.commands.executeCommand('asm.stop');
    await waitFor('the .exe to be deleted', () => !existsSync(exe));
  });

  it('follows the settings that delete the build files', async () => {
    const settings = vscode.workspace.getConfiguration('asm');
    await open('files.asm', program('  nop'));
    await vscode.commands.executeCommand('asm.run');
    assert.equal(existsSync(join(folder, 'files.lst')), false);
    assert.equal(existsSync(join(folder, 'files.obj')), false);
    await settings.update('deleteLstFileAfterRun', false, vscode.ConfigurationTarget.Global);
    try {
      await vscode.commands.executeCommand('asm.run');
      assert.equal(existsSync(join(folder, 'files.lst')), true);
      assert.equal(existsSync(join(folder, 'files.obj')), false);
    } finally {
      await settings.update('deleteLstFileAfterRun', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it('follows the new settings, and the old ones when those are not set', async () => {
    const settings = vscode.workspace.getConfiguration('asm');
    const set = (name: string, value: unknown) =>
      settings.update(name, value, vscode.ConfigurationTarget.Global);
    await open('kept.asm', waiting);
    const debug = async () => {
      await vscode.commands.executeCommand('asm.debug');
      const console = hasConsole(join(folder, 'kept.exe'));
      await vscode.commands.executeCommand('asm.stop');
      return console;
    };
    try {
      await set('showTerminalInDebugMode', false);
      assert.equal(await debug(), false);
      await set('debugConsole', true);
      assert.equal(await debug(), true);
      await set('keepFiles', ['exe', 'obj']);
      await debug();
      for (const [name, kept] of Object.entries({ exe: true, obj: true, lst: false })) {
        assert.equal(existsSync(join(folder, `kept.${name}`)), kept, name);
      }
      await open('ends.asm', program('  nop'));
      await vscode.commands.executeCommand('asm.debug');
      await vscode.commands.executeCommand('asm.stop');
      // The program that stays does not wait for OllyDbg.
      execFileSync(join(folder, 'ends.exe'), { timeout: 5000 });
    } finally {
      for (const name of ['showTerminalInDebugMode', 'debugConsole', 'keepFiles']) {
        await set(name, undefined);
      }
    }
  });

  it('works when a setting has a wrong kind of value', async () => {
    const settings = vscode.workspace.getConfiguration('asm');
    const wrong = { toolsFolder: 5, keepFiles: true, debugConsole: 'no' };
    try {
      for (const [name, value] of Object.entries(wrong)) {
        await settings.update(name, value, vscode.ConfigurationTarget.Global);
      }
      await open('odd.asm', program('  nop'));
      await vscode.commands.executeCommand('asm.run');
      assert.ok(existsSync(join(folder, 'odd.exe')));
      assert.equal(existsSync(join(folder, 'odd.obj')), false);
    } finally {
      for (const name of Object.keys(wrong)) {
        await settings.update(name, undefined, vscode.ConfigurationTarget.Global);
      }
    }
  });

  it('asks for the tools folder when it is wrong, and builds nothing on Escape', async () => {
    const settings = vscode.workspace.getConfiguration('asm');
    const tools = settings.get('executablePath');
    await settings.update('executablePath', 'C:\\nowhere', vscode.ConfigurationTarget.Global);
    try {
      await open('notools.asm', program('  nop'));
      let done = false;
      const running = vscode.commands.executeCommand('asm.run').then(() => (done = true));
      await new Promise((resolve) => setTimeout(resolve, 1000));
      assert.equal(done, false, 'it did not ask');
      await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
      await running;
      assert.equal(existsSync(join(folder, 'notools.exe')), false);
    } finally {
      await settings.update('executablePath', tools, vscode.ConfigurationTarget.Global);
    }
  });

  describe('without the tools', () => {
    /** Where VS Code lets the extension keep its files. */
    const storage = join(
      dirname(process.env.ASM_TEST_SETTINGS ?? ''),
      'globalStorage',
      'gateadavid.asmollydbg',
    );
    const settings = () => vscode.workspace.getConfiguration('asm');
    const tools = settings().get<string>('executablePath', '');
    let server: Server;
    let restore: (() => void)[];
    /** The titles of the menu, and what to choose from it. */
    let asked: string[];
    let answers: string[];
    let messages: string[];

    before(async () => {
      const zip = join(folder, 'tools.zip');
      const script = `
        Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::Open($env:TO, 'Create')
        foreach ($name in 'nasm\\nasm.exe', 'nasm\\ALINK.EXE', 'ollydbg\\ollydbg.exe') {
          [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$env:FROM\\$name", "asm_tools/$($name.Replace('\\', '/'))")
        }
        $zip.Dispose()`;
      execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
        env: { ...process.env, FROM: tools, TO: zip },
      });
      const bytes = readFileSync(zip);
      server = createServer((_, response) => response.end(bytes));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as AddressInfo;
      toolsZip.url = `http://127.0.0.1:${port}/tools.zip`;
      toolsZip.hash = createHash('sha256').update(bytes).digest('hex');
    });

    after(() => {
      server.close();
      server.closeAllConnections();
    });

    beforeEach(async () => {
      asked = [];
      answers = [];
      messages = [];
      const say = (text: string) => Promise.resolve(void messages.push(text));
      restore = [
        replace(vscode.window, {
          showQuickPick: (items: { label: string }[], options: { title: string }) => {
            asked.push(options.title);
            const answer = answers.shift() ?? 'nothing';
            return Promise.resolve(items.find((item) => item.label.includes(answer)));
          },
          showInformationMessage: say,
          showWarningMessage: say,
        }),
      ];
      await settings().update('executablePath', undefined, vscode.ConfigurationTarget.Global);
    });

    afterEach(async () => {
      restore.forEach((task) => task());
      await settings().update('toolsFolder', undefined, vscode.ConfigurationTarget.Global);
      await settings().update('executablePath', tools, vscode.ConfigurationTarget.Global);
      rmSync(join(storage, 'asm_tools'), { recursive: true, force: true, maxRetries: 10 });
    });

    it('installs them with one click, and then runs the program', async () => {
      answers = ['Install'];
      await open('install.asm', program('  nop'));
      await vscode.commands.executeCommand('asm.run');
      assert.ok(existsSync(join(folder, 'install.exe')));
      assert.deepEqual(readdirSync(storage), ['asm_tools']);
      await vscode.commands.executeCommand('asm.run');
      assert.equal(asked.length, 1, 'it asked again');
      // The place of the tools is not a setting: settings can be shared between computers.
      assert.equal(settings().get('toolsFolder'), '');
    });

    it('says why it cannot install them, and helps to do it by hand', async () => {
      restore.push(replace(toolsZip, { url: 'http://127.0.0.1:1/tools.zip' }));
      const opened: string[] = [];
      const folders = [folder, join(tools, 'nasm')];
      restore.push(
        replace(vscode.window, {
          showOpenDialog: () => Promise.resolve([vscode.Uri.file(folders.shift() ?? '')]),
        }),
        replace(vscode.env, {
          openExternal: (uri: vscode.Uri) => Promise.resolve(opened.push(uri.toString()) > 0),
        }),
      );
      answers = ['Install', 'browser', 'Choose', 'Choose'];
      await open('setup.asm', program('  nop'));
      await vscode.commands.executeCommand('asm.run');
      assert.equal(asked.length, 4);
      assert.match(asked[1], /could not be installed: no connection to 127\.0\.0\.1/);
      assert.match(opened[0], /tools\.zip$/);
      assert.match(asked[3], /nasm\.exe/, 'it did not say what is wrong with the first folder');
      assert.equal(settings().get<string>('toolsFolder', '').toLowerCase(), tools.toLowerCase());
      assert.ok(existsSync(join(folder, 'setup.exe')));
    });

    it('installs them from the start page, and says so when they are there', async () => {
      await vscode.commands.executeCommand('asm.install');
      assert.ok(existsSync(join(storage, 'asm_tools', 'nasm', 'nasm.exe')));
      assert.deepEqual(asked, []);
      assert.match(messages[0], /ready/);
      await vscode.commands.executeCommand('asm.install');
      assert.match(messages[1], /already .*asm_tools/);
    });

    it('uses the installed ones when the folder in the settings is wrong, and says so', async () => {
      await vscode.commands.executeCommand('asm.install');
      await settings().update('toolsFolder', 'C:\\nowhere', vscode.ConfigurationTarget.Global);
      messages = [];
      await open('wrong.asm', program('  nop'));
      await vscode.commands.executeCommand('asm.run');
      await vscode.commands.executeCommand('asm.run');
      assert.ok(existsSync(join(folder, 'wrong.exe')));
      assert.equal(messages.length, 1);
      assert.match(messages[0], /C:\\nowhere/);
    });
  });

  it('runs a program in its own folder, so that it finds its files there', async () => {
    mkdirSync(join(folder, "lab [8] it's"), { recursive: true });
    const text = `bits 32
global start
extern exit, fopen
import exit msvcrt.dll
import fopen msvcrt.dll
segment data use32 class=data
  name db "ana.txt", 0
  mode db "w", 0
segment code use32 class=code
start:
  push dword mode
  push dword name
  call [fopen]
  push dword 0
  call [exit]
`;
    await open("lab [8] it's\\files [1].asm", text);
    await vscode.commands.executeCommand('asm.run');
    await waitFor('ana.txt', () => existsSync(join(folder, "lab [8] it's", 'ana.txt')));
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
    assert.ok(hasConsole(exe), 'there is no window to type input in');
    const start = Date.now();
    await vscode.commands.executeCommand('asm.stop');
    assert.ok(Date.now() - start < 5000, 'Stop had to wait for OllyDbg');
    for (const extension of ['exe', 'obj', 'lst']) {
      const file = join(folder, `debug.${extension}`);
      await waitFor(`${file} to be deleted`, () => !existsSync(file));
    }
  });

  it('keeps the input and the output in the terminal while OllyDbg has the program', async () => {
    const text = program(
      `  push dword n
  push dword number
  call [scanf]
  shl dword [n], 1
  push dword mode
  push dword name
  call [fopen]
  push dword [n]
  push dword number
  push eax
  call [fprintf]`,
    )
      .replace('extern exit', 'extern exit, scanf, fopen, fprintf')
      .replace(
        'segment code',
        `import scanf msvcrt.dll
import fopen msvcrt.dll
import fprintf msvcrt.dll
  n dd 0
  number db "%d", 0
  mode db "w", 0
  name db "double.txt", 0
segment code`,
      );
    await open('typed.asm', text);
    await vscode.commands.executeCommand('asm.debug');
    assert.deepEqual(problemsOf('typed.asm'), []);
    const [debugged] = findDebugged('typed.exe');
    assert.ok(debugged.program, 'OllyDbg started the program itself');
    await waitUntilAt(debugged.program);
    await press(debugged.ollydbg, 'F9');
    const terminals = vscode.window.terminals.filter(({ name }) => name === 'Assembly');
    assert.equal(terminals.length, 1);
    terminals[0].sendText('21');
    const answer = join(folder, 'double.txt');
    await waitFor('the program to end', () => existsSync(answer) && statSync(answer).size > 0);
    assert.equal(readFileSync(answer, 'utf8'), '42');
    // The terminal is free again after Stop.
    await vscode.commands.executeCommand('asm.stop');
    await waitFor('the .exe to be deleted', () => !existsSync(join(folder, 'typed.exe')));
    terminals[0].sendText("Set-Content free.txt 'yes'");
    await waitFor('the terminal', () => existsSync(join(folder, 'free.txt')));
  });

  it('gives the program its own window if the setting says so', async () => {
    const settings = vscode.workspace.getConfiguration('asm');
    await settings.update('debugInTerminal', false, vscode.ConfigurationTarget.Global);
    try {
      await open('window.asm', waiting);
      await vscode.commands.executeCommand('asm.debug');
      assert.deepEqual(
        findDebugged('window.exe').map(({ program }) => program),
        [undefined],
      );
      assert.ok(hasConsole(join(folder, 'window.exe')));
    } finally {
      await vscode.commands.executeCommand('asm.stop');
      await settings.update('debugInTerminal', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it('gives the program its own window when the terminal cannot start it', async () => {
    await closeTerminals();
    const { createTerminal } = vscode.window;
    const restore = replace(vscode.window, {
      createTerminal: (options: vscode.TerminalOptions) =>
        createTerminal({ ...options, shellArgs: ['-NoProfile', '-Command', 'exit 1'] }),
    });
    try {
      await open('alone.asm', waiting);
      const debugging = vscode.commands.executeCommand('asm.debug');
      await waitFor('the build', () => existsSync(join(folder, 'alone.exe')));
      // It must stay with the file that was in front before.
      await open('front.asm', waiting);
      await debugging;
      assert.deepEqual(
        findDebugged('alone.exe').map(({ program }) => program),
        [undefined],
      );
      assert.equal(existsSync(join(folder, 'front.exe')), false);
      await vscode.commands.executeCommand('asm.stop');
      await waitFor('the .exe to be deleted', () => !existsSync(join(folder, 'alone.exe')));
      assert.equal(existsSync(join(folder, 'alone.obj')), false);
    } finally {
      restore();
    }
  });

  it('uses a new terminal when the first one is busy with something else', async () => {
    await open('busy.asm', program('  nop'));
    await vscode.commands.executeCommand('asm.run');
    const find = () => vscode.window.terminals.filter(({ name }) => name === 'Assembly');
    const [first] = find();
    first.sendText('cmd /k echo ready');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await vscode.commands.executeCommand('asm.debug');
    const [debugged] = findDebugged('busy.exe');
    assert.ok(debugged.program, 'the program is not in the terminal');
    assert.equal(first.exitStatus, undefined, 'the first terminal was closed');
    assert.equal(find().length, 2);
    await vscode.commands.executeCommand('asm.stop');
    first.dispose();
  });

  it('keeps the terminal when Windows needs a long time to start the program', async () => {
    await open('slow.asm', program('  nop'));
    await vscode.commands.executeCommand('asm.run');
    const find = () => vscode.window.terminals.filter(({ name }) => name === 'Assembly');
    const [terminal, ...others] = find();
    assert.deepEqual(others, []);
    // Like an antivirus program that looks at every new program first.
    terminal.sendText(
      "function New-Object($type) { if ($type -like '*StartInfo') { Start-Sleep 7 }; Microsoft.PowerShell.Utility\\New-Object $type @args }",
    );
    terminal.sendText("Set-Content slow.txt 'yes'");
    await waitFor('the terminal', () => existsSync(join(folder, 'slow.txt')));
    const start = Date.now();
    await vscode.commands.executeCommand('asm.debug');
    assert.ok(Date.now() - start > 7000, 'it was not slow');
    assert.ok(findDebugged('slow.exe')[0].program, 'the program is not in the terminal');
    assert.equal(find().length, 1);
  });

  it('starts nothing when Stop is pressed while it builds', async () => {
    for (const command of ['asm.run', 'asm.debug']) {
      await open('stopped.asm', waiting);
      const exe = join(folder, 'stopped.exe');
      const started = vscode.commands.executeCommand(command);
      await vscode.commands.executeCommand('asm.stop');
      await started;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.ok(!existsSync(exe) || canWrite(exe), `${command} started it`);
      assert.deepEqual(findDebugged('stopped.exe'), []);
      assert.equal(existsSync(join(folder, 'stopped.obj')), false);
    }
  });

  it('opens nothing when Stop is pressed while the program starts', async () => {
    await open('early.asm', waiting);
    const debugging = vscode.commands.executeCommand('asm.debug');
    const exe = join(folder, 'early.exe');
    await waitFor('the program to start', () => existsSync(exe) && !canWrite(exe));
    await vscode.commands.executeCommand('asm.stop');
    await debugging;
    await waitFor('the .exe to be deleted', () => !existsSync(exe));
    assert.deepEqual(findDebugged('early.exe'), []);
  });

  it('uses one terminal after Stop is pressed while the program starts', async () => {
    const find = () => vscode.window.terminals.filter(({ name }) => name === 'Assembly');
    const exe = join(folder, 'again.exe');
    /** Presses F5, then Stop before the program runs, and then F5 again. */
    const debugTwice = async (untilStop: () => Promise<unknown>, stays: boolean) => {
      const debugging = vscode.commands.executeCommand('asm.debug');
      await untilStop();
      await vscode.commands.executeCommand('asm.stop');
      await debugging;
      await waitFor('the .exe to be deleted', () => !existsSync(exe));
      assert.deepEqual(findDebugged('again.exe'), []);
      if (stays) {
        find()[0].sendText("Set-Content idle.txt 'yes'");
        await waitFor('the terminal', () => existsSync(join(folder, 'idle.txt')));
      } else {
        await waitFor('the terminal to close', () => find().length === 0);
      }
      await vscode.commands.executeCommand('asm.debug');
      assert.ok(findDebugged('again.exe')[0].program, 'the program is not in the terminal');
      assert.equal(find().length, 1);
    };
    await open('again.asm', waiting);
    await closeTerminals();
    // PowerShell needs a moment to start in a new terminal.
    await debugTwice(() => waitFor('the terminal', () => find().length === 1), false);
    await vscode.commands.executeCommand('asm.stop');
    await waitFor('the .exe to be deleted', () => !existsSync(exe));
    // An open terminal is ready at once, so give it something to do.
    find()[0].sendText('Start-Sleep 3');
    await debugTwice(() => new Promise((resolve) => setTimeout(resolve, 1500)), true);
  });

  it('closes the program when OllyDbg closes', async () => {
    await open('closed.asm', waiting);
    await vscode.commands.executeCommand('asm.debug');
    const [{ ollydbg, program: pid }] = findDebugged('closed.exe');
    assert.ok(pid);
    // Before OllyDbg has the program, nothing else would stop it.
    process.kill(ollydbg);
    await waitFor('the .exe to be deleted', () => !existsSync(join(folder, 'closed.exe')));
  });

  it('saves and links another open file, and deletes its build files', async () => {
    const other = await open('module.asm', '');
    const text = 'bits 32\nglobal helper\nsegment code use32 class=code\nhelper:\n  ret\n';
    await other.edit((edit) => edit.insert(new vscode.Position(0, 0), text));
    await open(
      'modular.asm',
      program('  call helper').replace('extern exit', 'extern exit, helper'),
    );
    await vscode.commands.executeCommand('asm.run');
    assert.deepEqual(problemsOf('modular.asm'), []);
    assert.equal(other.document.isDirty, false);
    assert.ok(existsSync(join(folder, 'modular.exe')));
    for (const name of ['module.obj', 'module.lst', 'modular.obj', 'modular.lst']) {
      assert.equal(existsSync(join(folder, name)), false, name);
    }
  });

  it('debugs a program made of several files, and deletes all its build files on Stop', async () => {
    writeFileSync(
      join(folder, 'endless.asm'),
      'bits 32\nglobal endless\nsegment code use32 class=code\nendless:\n  jmp endless\n',
    );
    await open(
      'parts.asm',
      program('  call endless').replace('extern exit', 'extern exit, endless'),
    );
    void vscode.commands.executeCommand('asm.debug');
    const exe = join(folder, 'parts.exe');
    await waitFor('OllyDbg to load the program', () => existsSync(exe) && !canWrite(exe));
    await waitFor('OllyDbg', () => findDebugged('parts.exe').length === 1);
    await vscode.commands.executeCommand('asm.stop');
    for (const name of ['parts.exe', 'parts.obj', 'parts.lst', 'endless.obj', 'endless.lst']) {
      await waitFor(`${name} to be deleted`, () => !existsSync(join(folder, name)));
    }
    assert.ok(existsSync(join(folder, 'endless.asm')));
  });

  it('leaves no .lst or .obj behind when the build fails', async () => {
    await open('unlinked.asm', 'bits 32\nsegment code\n  nop\n');
    await vscode.commands.executeCommand('asm.run');
    assert.notDeepEqual(problemsOf('unlinked.asm'), []);
    assert.equal(existsSync(join(folder, 'unlinked.lst')), false);
    assert.equal(existsSync(join(folder, 'unlinked.obj')), false);
  });

  it('does not write to the user settings', async () => {
    await open('one.asm', program('  nop'));
    await vscode.commands.executeCommand('asm.run');
    await open('two.txt', 'text');
    await vscode.commands.executeCommand('asm.stop');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.deepEqual(readSettings(), settingsAtStart);
  });
});

async function closeTerminals() {
  for (const terminal of vscode.window.terminals) {
    terminal.dispose();
  }
  await waitFor('the terminals to close', () => vscode.window.terminals.length === 0);
}

/** Replaces functions of an object. Returns a function that puts them back. */
function replace(target: object, changes: Record<string, unknown>): () => void {
  const before = Object.fromEntries(
    Object.keys(changes).map((key) => [key, Reflect.get(target, key) as unknown]),
  );
  Object.assign(target, changes);
  return () => Object.assign(target, before);
}

/** Whether Windows gives the program a console window. It says so in the header of the .exe. */
function hasConsole(exe: string): boolean {
  const bytes = readFileSync(exe);
  const header = bytes.readUInt32LE(0x3c);
  return bytes.readUInt16LE(header + 92) === 3;
}

/**
 * Every OllyDbg that has this program open. `program` is the process id of the program if it runs in
 * the terminal, and nothing if OllyDbg started it.
 */
function findDebugged(name: string): { ollydbg: number; program?: number }[] {
  // Only in the folder of this test, because the tests can run twice at the same time.
  const path = `*${basename(dirname(folder))}*\\${name}*`;
  const script = `
    $programs = Get-CimInstance Win32_Process -Filter "Name='${name}'" | Where-Object ExecutablePath -like '${path}'
    foreach ($ollydbg in Get-CimInstance Win32_Process -Filter "Name='ollydbg.exe'") {
      if ($ollydbg.CommandLine -like '${path}') { "$($ollydbg.ProcessId)" }
      foreach ($program in $programs) {
        if ($ollydbg.CommandLine -match "-p $($program.ProcessId)$") { "$($ollydbg.ProcessId) $($program.ProcessId)" }
      }
    }`;
  const args = ['-NoProfile', '-Command', script];
  return execFileSync('powershell.exe', args, { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter((line) => /^\d/.test(line))
    .map((line) => line.split(' ').map(Number))
    .map(([ollydbg, program]) => ({ ollydbg, program }));
}

/** The text of every line that has an error. */
function errorLines(document: vscode.TextDocument): string[] {
  const problems = vscode.languages.getDiagnostics(document.uri);
  return problems.map((problem) => document.lineAt(problem.range.start.line).text);
}

/** The help that VS Code shows for a piece of the code. */
async function hover(document: vscode.TextDocument, text: string, offset = 0): Promise<string> {
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    'vscode.executeHoverProvider',
    document.uri,
    document.positionAt(document.getText().indexOf(text) + offset),
  );
  return hovers
    .flatMap(({ contents }) => contents)
    .map((content) => (typeof content === 'string' ? content : content.value))
    .join('\n')
    .replaceAll('&nbsp;', ' ');
}

/** The file and the line that VS Code jumps to for a piece of the code. */
async function definition(document: vscode.TextDocument, text: string, offset = 0) {
  const [place] = await vscode.commands.executeCommand<vscode.Location[]>(
    'vscode.executeDefinitionProvider',
    document.uri,
    document.positionAt(document.getText().indexOf(text) + offset),
  );
  if (!place) {
    return undefined;
  }
  const target = await vscode.workspace.openTextDocument(place.uri);
  return [basename(target.fileName), target.lineAt(place.range.start).text];
}

/** Chooses a fix from the lightbulb on the first error. */
async function fix(document: vscode.TextDocument, title: string) {
  const [problem] = vscode.languages.getDiagnostics(document.uri);
  const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
    'vscode.executeCodeActionProvider',
    document.uri,
    problem.range,
  );
  const action = actions.find((item) => item.title === title);
  assert.ok(action, `${title} is not in: ${actions.map((item) => item.title).join(', ')}`);
  if (action.edit) {
    assert.ok(await vscode.workspace.applyEdit(action.edit));
  }
  if (action.command) {
    const { command, arguments: args = [] } = action.command;
    await vscode.commands.executeCommand(command, ...(args as unknown[]));
  }
}

function problemsOf(name: string): string[] {
  const uri = vscode.Uri.file(join(folder, name));
  return vscode.languages.getDiagnostics(uri).map((problem) => problem.message);
}

/** Windows does not allow writing to the .exe file of a running program. */
function canWrite(file: string): boolean {
  try {
    writeFileSync(file, '', { flag: 'r+' });
    return true;
  } catch {
    return false;
  }
}
