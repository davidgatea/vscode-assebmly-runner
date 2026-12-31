import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import * as vscode from 'vscode';
import { canAttach } from './attach';
import { alink, build, nasm, ollydbg, outputFiles, type BuildResult } from './build';
import { explainCrash, isCrash, type Program } from './crashes';
import { lineOf } from './fixes';
import { LanguageHelp } from './language';
import { sameName } from './modules';
import { ProblemList } from './problems';
import { openOllyDbg, powershell, readCrash, stopProgram, stopTree, whenFree } from './processes';
import { listenToShell, shellScript } from './shell';
import { debugConsole, debugInTerminal, keepsFile, type BuildFile } from './settings';
import { example, template } from './template';
import { Tools } from './tools';

let runner: AssemblyRunner | undefined;

export function activate(context: vscode.ExtensionContext) {
  const tools = new Tools(context);
  new LanguageHelp(context, tools);
  if (process.platform === 'win32') {
    runner = new AssemblyRunner(context, tools);
  }
  const commands = {
    'asm.template': insertTemplate,
    'asm.new': () => openProgram(template),
    'asm.example': () => openProgram(example),
    ...(runner?.commands ?? {
      'asm.run': warn,
      'asm.debug': warn,
      'asm.stop': warn,
      'asm.install': warn,
      'asm.chooseTools': warn,
    }),
  };
  for (const [name, command] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(name, command));
  }
}

/** VS Code waits for this for a few seconds. */
export function deactivate(): Promise<void> | undefined {
  return runner?.end();
}

function warn() {
  void vscode.window.showWarningMessage('Assembly Runner only works on Windows.');
}

class AssemblyRunner {
  readonly commands = {
    'asm.run': () => this.once(() => this.run()),
    'asm.debug': () => this.once(() => this.debug()),
    'asm.stop': () => {
      this.stops++;
      this.starting?.();
      return this.stop();
    },
    'asm.install': () => this.once(() => this.tools.install()),
    'asm.chooseTools': () => this.once(() => this.chooseTools()),
  };

  private readonly problems: ProblemList;
  private readonly output = vscode.window.createOutputChannel('Assembly Runner');
  private terminal?: vscode.Terminal;
  private readonly shell = listenToShell(
    (code) => this.explain(code),
    (pid) => this.starting?.(pid) !== undefined,
  );
  /**
   * Ends the wait for a program that starts in the terminal, with its process id if it started. With
   * 0 the terminal is about to start it.
   */
  private starting?: (pid?: number) => true;
  /** The program that runs in the terminal, to explain it if it crashes. */
  private running?: Program & { exe: string; since: Date };
  /** Every .exe file that was started. One can still be starting when Stop looks for it. */
  private readonly programs: Set<string>;
  /** The open OllyDbg. `closed` is done when it is gone and its files are deleted. */
  private debugger?: { pid?: number; inTerminal: boolean; closed: Promise<void> };
  private busy = false;
  /** How many times the user pressed Stop, to see if it happens while a program starts. */
  private stops = 0;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly tools: Tools,
  ) {
    // Remembered, so that Stop still works after VS Code reloads.
    this.programs = new Set(context.workspaceState.get<string[]>('programs'));
    this.problems = new ProblemList(context);
    context.subscriptions.push(
      this.output,
      { dispose: () => this.shell.close() },
      vscode.window.onDidChangeActiveTerminal(() => this.updateOwnTerminal()),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateOwnTerminal()),
    );
  }

  /** Lets F5 and F6 work while the cursor is in the terminal of the last run. */
  private updateOwnTerminal() {
    const name = vscode.window.activeTextEditor?.document.fileName ?? '';
    const own = this.terminal !== undefined && vscode.window.activeTerminal === this.terminal;
    const value = own && /\.(asm|nasm)$/i.test(name);
    void vscode.commands.executeCommand('setContext', 'asm.ownTerminal', value);
  }

  private async run() {
    const { stops } = this;
    const built = await this.build([nasm, alink], () => ({ consoleWindow: true }));
    if (!built) {
      return;
    }
    const { sources, exe, program } = built;
    await this.deleteFiles(sources, ['lst', 'obj']);
    if (this.stops !== stops) {
      return;
    }
    this.running = { ...program, exe, since: new Date() };
    this.startInTerminal(exe, '&');
  }

  /** Starts a program in the terminal. The command comes before its name. */
  private startInTerminal(exe: string, command: string): vscode.Terminal {
    if (this.terminal && this.isTerminalOpen()) {
      // Escape clears what is typed on the line, so that it does not run.
      this.terminal.sendText('\u001b', false);
      this.terminal.sendText('cls');
    } else {
      // Always PowerShell: the command below does not work in cmd or Git Bash.
      this.terminal = vscode.window.createTerminal({
        name: 'Assembly',
        shellPath: powershell,
        shellArgs: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', shellScript(this.shell.pipe)],
        isTransient: true,
      });
    }
    this.terminal.show();
    this.updateOwnTerminal();
    // In its own folder, so that the program finds its files there.
    this.terminal.sendText(
      `Set-Location -LiteralPath ${quote(dirname(exe))}; ${command} ${quote(`.\\${basename(exe)}`)}`,
    );
    return this.terminal;
  }

  /**
   * Starts a program in the terminal, where it waits for OllyDbg. Returns its process id, or nothing
   * if that is not possible.
   */
  private async startWaiting(exe: string): Promise<number | undefined> {
    const { stops } = this;
    const pid = this.isTerminalOpen() ? await this.tryTerminal(exe) : undefined;
    return pid === undefined && this.stops === stops ? this.tryTerminal(exe) : pid;
  }

  private isTerminalOpen(): boolean {
    return this.terminal !== undefined && !this.terminal.exitStatus;
  }

  private async tryTerminal(exe: string): Promise<number | undefined> {
    const { stops } = this;
    const wasOpen = this.isTerminalOpen();
    const subscriptions: vscode.Disposable[] = [];
    const pid = await new Promise<number | undefined>((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const wait = (time: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => resolve(undefined), time);
      };
      wait(wasOpen ? 5000 : 20_000);
      this.starting = (id) => {
        if (id === 0) {
          // The terminal is not busy, but Windows can need a long time to start a new program.
          wait(20_000);
        } else {
          resolve(id);
        }
        return true;
      };
      const terminal = this.startInTerminal(exe, 'Debug-Program');
      subscriptions.push(
        { dispose: () => clearTimeout(timer) },
        vscode.window.onDidCloseTerminal((closed) => {
          if (closed === terminal) {
            resolve(undefined);
          }
        }),
      );
    });
    this.starting = undefined;
    vscode.Disposable.from(...subscriptions).dispose();
    if (pid === undefined && this.stops === stops) {
      // The terminal that was open can be busy with something else. Then it stays as it is.
      this.terminal = undefined;
    } else if (pid === undefined && !wasOpen) {
      // The user pressed Stop. Nobody has used this terminal, and it still has a command to do.
      this.terminal?.dispose();
      this.terminal = undefined;
    }
    return pid;
  }

  /** Says in the terminal why the program crashed, and underlines the line that did it. */
  private async explain(code: number): Promise<string> {
    const { running } = this;
    if (!running) {
      return '';
    }
    const place = await readCrash(running.exe, running.since, isCrash(code) ? 10 : 2);
    if (!place && !isCrash(code)) {
      return '';
    }
    const { message, file, line, fixes } = explainCrash({ code, ...place }, running);
    if (!file || !line) {
      return `The program crashed.\r\n${message}`;
    }
    if (this.running === running) {
      const source = running.parts.find((part) => sameName(part.file, file));
      this.problems.add(
        {
          file,
          line,
          severity: 'error',
          message: `The program crashed here. ${message}`,
          fixes,
        },
        source && lineOf(source.code, line),
      );
    }
    return `The program crashed at ${basename(file)}:${line}\r\n${message}`;
  }

  private async debug(): Promise<void> {
    const { stops } = this;
    const built = await this.build([nasm, alink, ollydbg], (document, root) => {
      const consoleWindow = debugConsole(document);
      const isWanted = consoleWindow && debugInTerminal(document);
      return { consoleWindow, waits: isWanted && canAttach(join(root, ollydbg)) };
    });
    if (!built) {
      return;
    }
    const { sources, exe, root, plain } = built;
    const isWanted = () => this.stops === stops;
    const running = plain && isWanted() ? await this.startWaiting(exe) : undefined;
    if (!isWanted()) {
      await stopProgram(exe);
      return this.cleanUp(sources, plain);
    }
    if (plain && running === undefined) {
      await stopProgram(exe);
      await whenFree(() => writeFile(exe, plain));
      void vscode.window.showInformationMessage(
        'The program could not start in the terminal, so it has its own window.',
      );
    }
    const { pid, closed } = openOllyDbg(join(root, ollydbg), exe, running);
    const session = {
      pid,
      inTerminal: running !== undefined,
      closed: closed
        .catch((error: Error) => {
          void vscode.window.showErrorMessage(`OllyDbg could not start: ${error.message}`);
        })
        // Windows ends the program too, unless OllyDbg did not have it yet.
        .then(() => (running === undefined ? undefined : stopProgram(exe, 1000)))
        .then(() => this.cleanUp(sources, plain))
        .then(async () => {
          if (this.debugger === session) {
            this.debugger = undefined;
            await vscode.commands.executeCommand('setContext', 'asm.debugging', false);
          }
        }),
    };
    this.debugger = session;
    await vscode.commands.executeCommand('setContext', 'asm.debugging', true);
  }

  private async stop() {
    await this.closeDebugger();
    await Promise.all([...this.programs].map((exe) => stopProgram(exe)));
  }

  private async closeDebugger() {
    if (this.debugger?.pid !== undefined) {
      const { pid, closed } = this.debugger;
      await stopTree(pid);
      // An OllyDbg that runs as administrator cannot be stopped from here, so do not wait forever.
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 5000))]);
    }
  }

  /** VS Code closes or reloads. The terminal goes away, and with it the program that is in it. */
  async end() {
    if (this.debugger?.inTerminal) {
      await this.closeDebugger();
    }
  }

  /** Runs one build at a time. A second key press while one is going does nothing. */
  private async once(task: () => Promise<void>) {
    if (this.busy) {
      return;
    }
    this.busy = true;
    try {
      await task();
    } finally {
      this.busy = false;
    }
  }

  /** Saves and builds the open file. Returns undefined if there is nothing to start. */
  private async build(
    needed: string[],
    choose: (
      document: vscode.TextDocument,
      root: string,
    ) => { consoleWindow: boolean; waits?: boolean },
  ): Promise<
    { sources: string[]; exe: string; root: string; program: Program; plain?: Buffer } | undefined
  > {
    const document = await savedDocument();
    const root = document && (await this.tools.get(document.uri, needed));
    if (!root) {
      return undefined;
    }
    const { exe } = outputFiles(document.fileName);
    // It can still be running from before VS Code was restarted.
    this.programs.add(exe);
    await this.context.workspaceState.update('programs', [...this.programs]);
    await this.stop();
    try {
      const saveOthers = () => saveFolder(dirname(document.fileName));
      const options = { ...choose(document, root), saveOthers };
      const result = await build(document.fileName, root, options);
      this.report(result);
      const { program, sources, plain } = result;
      if (!program) {
        await this.deleteFiles(sources, ['lst', 'obj']);
        return undefined;
      }
      return { sources, exe, root, program, plain };
    } catch (error) {
      void vscode.window.showErrorMessage(`The build could not start: ${String(error)}`);
      return undefined;
    }
  }

  private report({ ok, problems, log }: BuildResult) {
    this.output.clear();
    this.output.append(log);
    this.problems.show(problems);
    if (ok) {
      return;
    }
    const errors = problems.filter((problem) => problem.severity === 'error');
    const [{ file, line, message }] = errors;
    const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : '';
    // No buttons: VS Code keeps an error with buttons on the screen until it is closed.
    void vscode.window.showErrorMessage(`${basename(file)}:${line}: ${message}${more}`);
  }

  private async chooseTools() {
    const chosen = await this.tools.choose();
    if (chosen?.problem) {
      void vscode.window.showErrorMessage(chosen.problem);
    } else if (chosen?.path) {
      const used = this.tools.find(vscode.window.activeTextEditor?.document.uri) ?? chosen.path;
      void vscode.window.showInformationMessage(
        sameName(used, chosen.path)
          ? `The tools in ${used} are used now.`
          : `The folder is saved, but this window has its own setting: the tools in ${used}.`,
      );
    }
  }

  /** Deletes the files of a program that was debugged. If it stays, it is the one without the wait. */
  private async cleanUp(sources: string[], plain?: Buffer) {
    await this.deleteFiles(sources, ['lst', 'obj']);
    await this.deleteFiles(sources.slice(0, 1), ['exe']);
    const { exe } = outputFiles(sources[0]);
    if (plain && existsSync(exe)) {
      try {
        await whenFree(() => writeFile(exe, plain));
      } catch (error) {
        this.output.appendLine(`Could not write ${exe}: ${String(error)}`);
      }
    }
  }

  /** Deletes the build files of these sources, if the settings say so. */
  private async deleteFiles(sources: string[], kinds: BuildFile[]) {
    for (const source of sources) {
      const files = outputFiles(source);
      const uri = vscode.Uri.file(source);
      for (const kind of kinds.filter((name) => !keepsFile(name, uri))) {
        try {
          await rm(files[kind], { force: true, maxRetries: 10, retryDelay: 100 });
        } catch (error) {
          this.output.appendLine(`Could not delete ${files[kind]}: ${String(error)}`);
        }
      }
    }
  }
}

/** Saves the assembly files of a folder that are open and changed. */
async function saveFolder(folder: string) {
  for (const document of vscode.workspace.textDocuments) {
    const { fileName, isDirty } = document;
    if (isDirty && dirname(fileName) === folder && /\.(asm|nasm)$/i.test(fileName)) {
      await document.save();
    }
  }
}

/** A PowerShell string. It also ends at a curly quote, and doubling a quote keeps it as text. */
function quote(text: string): string {
  return `'${text.replace(/['‘’‚‛]/g, '$&$&')}'`;
}

/** The file in the editor, saved. For a new one, the user chooses the place. */
async function savedDocument(): Promise<vscode.TextDocument | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (editor?.document.isUntitled) {
    return saveNew(editor);
  }
  if (editor?.document.uri.scheme !== 'file') {
    void vscode.window.showInformationMessage(
      editor ? 'Save the file on this computer first.' : 'Open an assembly file first.',
    );
    return undefined;
  }
  const { document } = editor;
  return !document.isDirty || (await document.save()) ? document : undefined;
}

/** Saves a new file and shows it. The text goes through the editor, so nothing is lost on the way. */
async function saveNew({ document, selection, viewColumn }: vscode.TextEditor) {
  const { fsPath } = document.uri;
  // `code main.asm` opens a new file that has a place already.
  const uri =
    isAbsolute(fsPath) && !existsSync(fsPath) ? vscode.Uri.file(fsPath) : await askWhere();
  if (!uri) {
    return undefined;
  }
  if (!existsSync(uri.fsPath)) {
    await writeFile(uri.fsPath, '', { flag: 'wx' });
  }
  const saved = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(saved, { viewColumn, preview: false });
  const text = document.getText();
  await editor.edit((edit) => edit.replace(wholeOf(saved), text));
  editor.selection = selection;
  if (!(await saved.save())) {
    return undefined;
  }
  await closeNew(document, text);
  return saved;
}

/** Closes a new file whose text is saved, unless the user has typed in it since. */
async function closeNew(document: vscode.TextDocument, text: string) {
  if (document.getText() !== text) {
    return;
  }
  // VS Code does not ask about an empty one.
  const change = new vscode.WorkspaceEdit();
  change.delete(document.uri, wholeOf(document));
  await vscode.workspace.applyEdit(change);
  const uri = document.uri.toString();
  const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs);
  await vscode.window.tabGroups.close(
    tabs.filter(
      ({ input }) => input instanceof vscode.TabInputText && input.uri.toString() === uri,
    ),
  );
}

async function askWhere(): Promise<vscode.Uri | undefined> {
  const folder = vscode.workspace.workspaceFolders?.[0].uri.fsPath ?? homedir();
  // A program in C can have the same name, and its .exe would be replaced.
  const isTaken = (name: string) =>
    [name, ...Object.values(outputFiles(name))].some((file) => existsSync(join(folder, file)));
  let name = 'main.asm';
  for (let i = 2; isTaken(name); i++) {
    name = `main${i}.asm`;
  }
  return vscode.window.showSaveDialog({
    title: 'Save the program before it runs',
    defaultUri: vscode.Uri.file(join(folder, name)),
    filters: { Assembly: ['asm', 'nasm'] },
  });
}

function wholeOf(document: vscode.TextDocument): vscode.Range {
  return document.validateRange(new vscode.Range(0, 0, document.lineCount, 0));
}

/** Opens a new file with a program in it. */
async function openProgram(content: string) {
  const document = await vscode.workspace.openTextDocument({ language: 'nasm32', content });
  goToStart(await vscode.window.showTextDocument(document, { preview: false }));
}

/** Puts the cursor on the line after `start:`. */
function goToStart(editor: vscode.TextEditor) {
  const { document } = editor;
  const line = document.getText().split(/\r?\n/).indexOf('start:') + 1;
  const { end } = document.lineAt(line).range;
  editor.selection = new vscode.Selection(end, end);
  editor.revealRange(editor.selection);
}

async function insertTemplate() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    await openProgram(template);
    return;
  }
  const { document } = editor;
  if (document.getText().trim()) {
    const answer = await vscode.window.showInformationMessage(
      'Are you sure you want to replace the current file with the assembly template?',
      'Yes',
      'No',
    );
    if (answer !== 'Yes') {
      return;
    }
  }
  await editor.edit((edit) => edit.replace(wholeOf(document), template));
  goToStart(editor);
  if (document.isUntitled) {
    // It has no name yet that says what it is.
    await vscode.languages.setTextDocumentLanguage(document, 'nasm32');
  }
}
