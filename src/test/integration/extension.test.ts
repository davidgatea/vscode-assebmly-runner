import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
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
    assert.equal(countOllyDbg('double.exe'), 1);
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

  it('helps to download the tools and to choose their folder', async () => {
    const settings = () => vscode.workspace.getConfiguration('asm');
    const tools = settings().get<string>('executablePath', '');
    const asked: string[] = [];
    const answers = ['Download', 'Choose', 'Choose'];
    const folders = [folder, join(tools, 'nasm')];
    const opened: string[] = [];
    const restore = replace(vscode.window, {
      showQuickPick: (items: { label: string }[], options: { title: string }) => {
        asked.push(options.title);
        const answer = answers.shift() ?? 'nothing';
        return Promise.resolve(items.find((item) => item.label.includes(answer)));
      },
      showOpenDialog: () => Promise.resolve([vscode.Uri.file(folders.shift() ?? '')]),
    });
    const restoreEnv = replace(vscode.env, {
      openExternal: (uri: vscode.Uri) => Promise.resolve(opened.push(uri.toString()) > 0),
    });
    await settings().update('executablePath', undefined, vscode.ConfigurationTarget.Global);
    try {
      await open('setup.asm', program('  nop'));
      await vscode.commands.executeCommand('asm.run');
      assert.equal(opened.length, 1);
      assert.match(opened[0], /ASM_tools\.zip$/);
      assert.equal(asked.length, 3);
      assert.match(asked[2], /nasm\.exe/, 'it did not say what is wrong with the first folder');
      assert.equal(settings().get<string>('executablePath', '').toLowerCase(), tools.toLowerCase());
      assert.ok(existsSync(join(folder, 'setup.exe')));
    } finally {
      restore();
      restoreEnv();
      await settings().update('executablePath', tools, vscode.ConfigurationTarget.Global);
    }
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
    assert.equal(countOllyDbg('parts.exe'), 1);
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

/** How many OllyDbg windows have this program open. */
function countOllyDbg(program: string): number {
  const script = `@(Get-CimInstance Win32_Process -Filter "Name='ollydbg.exe'" | Where-Object CommandLine -like '*${program}*').Count`;
  return Number(
    execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }),
  );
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
