import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import * as vscode from 'vscode';
import {
  alink,
  build,
  cleanToolsPath,
  findTools,
  missingTools,
  nasm,
  ollydbg,
  outputFiles,
  type BuildResult,
} from './build';
import { explainCrash, isCrash, type Program } from './crashes';
import { lineOf } from './fixes';
import { LanguageHelp } from './language';
import { sameName } from './modules';
import { ProblemList } from './problems';
import { openOllyDbg, powershell, readCrash, stopProgram, stopTree } from './processes';
import { answerCrashes, shellScript } from './shell';
import { template } from './template';

const toolsUrl = 'https://www.cs.ubbcluj.ro/~vancea/asc/files/ASM_tools.zip';

export function activate(context: vscode.ExtensionContext) {
  new LanguageHelp(context);
  const commands =
    process.platform === 'win32'
      ? new AssemblyRunner(context).commands
      : { 'asm.run': warn, 'asm.debug': warn, 'asm.stop': warn, 'asm.template': insertTemplate };
  for (const [name, command] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(name, command));
  }
}

function warn() {
  void vscode.window.showWarningMessage('Assembly Runner only works on Windows.');
}

class AssemblyRunner {
  readonly commands = {
    'asm.run': () => this.once(() => this.run()),
    'asm.debug': () => this.once(() => this.debug()),
    'asm.stop': () => this.stop(),
    'asm.template': insertTemplate,
  };

  private readonly problems: ProblemList;
  private readonly output = vscode.window.createOutputChannel('Assembly Runner');
  private terminal?: vscode.Terminal;
  private readonly crashes = answerCrashes((code) => this.explain(code));
  /** The program that runs in the terminal, to explain it if it crashes. */
  private running?: Program & { exe: string; since: Date };
  /** Every .exe file that was started. One can still be starting when Stop looks for it. */
  private readonly programs: Set<string>;
  /** The open OllyDbg. `closed` is done when it is gone and its files are deleted. */
  private debugger?: { pid?: number; closed: Promise<void> };
  private busy = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    // Remembered, so that Stop still works after VS Code reloads.
    this.programs = new Set(context.workspaceState.get<string[]>('programs'));
    this.problems = new ProblemList(context);
    context.subscriptions.push(
      this.output,
      { dispose: () => this.crashes.close() },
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
    const built = await this.build([nasm, alink], () => true);
    if (!built) {
      return;
    }
    const { sources, exe, program } = built;
    await this.deleteFiles(sources, ['lst', 'obj']);

    if (this.terminal && !this.terminal.exitStatus) {
      // Escape clears what is typed on the line, so that it does not run.
      this.terminal.sendText('\u001b', false);
      this.terminal.sendText('cls');
    } else {
      // Always PowerShell: the command below does not work in cmd or Git Bash.
      this.terminal = vscode.window.createTerminal({
        name: 'Assembly',
        shellPath: powershell,
        shellArgs: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', shellScript(this.crashes.pipe)],
        isTransient: true,
      });
    }
    this.terminal.show();
    this.updateOwnTerminal();
    this.running = { ...program, exe, since: new Date() };
    // In its own folder, as in OllyDbg, so that the program finds its files there.
    this.terminal.sendText(
      `Set-Location -LiteralPath ${quote(dirname(exe))}; & ${quote(`.\\${basename(exe)}`)}`,
    );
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

  private async debug() {
    const built = await this.build([nasm, alink, ollydbg], (settings) =>
      settings.get('asm.showTerminalInDebugMode', true),
    );
    if (!built) {
      return;
    }
    const { sources, exe, root } = built;
    const { pid, closed } = openOllyDbg(join(root, ollydbg), exe);
    const session = {
      pid,
      closed: closed
        .catch((error: Error) => {
          void vscode.window.showErrorMessage(`OllyDbg could not start: ${error.message}`);
        })
        .then(() => this.deleteFiles(sources, ['lst', 'obj']))
        .then(() => this.deleteFiles(sources.slice(0, 1), ['exe']))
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
    if (this.debugger?.pid !== undefined) {
      const { pid, closed } = this.debugger;
      await stopTree(pid);
      // An OllyDbg that runs as administrator cannot be stopped from here, so do not wait forever.
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 5000))]);
    }
    await Promise.all([...this.programs].map(stopProgram));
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
    hasConsole: (settings: vscode.WorkspaceConfiguration) => boolean,
  ): Promise<{ sources: string[]; exe: string; root: string; program: Program } | undefined> {
    const document = vscode.window.activeTextEditor?.document;
    if (document?.uri.scheme !== 'file') {
      void vscode.window.showInformationMessage(
        document ? 'Save the file first, for example as main.asm.' : 'Open an assembly file first.',
      );
      return undefined;
    }
    if (document.isDirty && !(await document.save())) {
      return undefined;
    }
    const root = await this.toolsPath(document.uri, needed);
    if (!root) {
      return undefined;
    }
    const { exe } = outputFiles(document.fileName);
    // It can still be running from before VS Code was restarted.
    this.programs.add(exe);
    await this.context.workspaceState.update('programs', [...this.programs]);
    await this.stop();
    const settings = vscode.workspace.getConfiguration(undefined, document);
    try {
      const consoleWindow = hasConsole(settings);
      const saveOthers = () => saveFolder(dirname(document.fileName));
      const result = await build(document.fileName, root, { consoleWindow, saveOthers });
      this.report(result);
      const { program, sources } = result;
      if (!program) {
        await this.deleteFiles(sources, ['lst', 'obj']);
        return undefined;
      }
      return { sources, exe, root, program };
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

  /** Finds the folder with the assembly tools, and asks for it if it is not set or not right. */
  private async toolsPath(file: vscode.Uri, needed: string[]): Promise<string | undefined> {
    // The tools can come with a portable VS Code inside their folder.
    const portable = join(__dirname, '../../../../../..');
    if (missingTools(portable, needed).length === 0) {
      return portable;
    }
    const settings = vscode.workspace.getConfiguration(undefined, file);
    const saved = cleanToolsPath(settings.get('asm.executablePath', ''));
    if (saved && missingTools(saved, needed).length === 0) {
      return saved;
    }
    const missing = (folder: string) =>
      `Not found in ${folder}: ${missingTools(folder, needed).join(', ')}`;
    const download = {
      label: '$(cloud-download) Download the tools',
      detail: 'Opens ASM_tools.zip in your browser. Unzip it, then choose its folder here.',
    };
    const choose = {
      label: '$(folder-opened) Choose the tools folder...',
      detail: 'The folder that contains the nasm and ollydbg folders, such as C:\\asm_tools.',
    };
    let title = saved ? missing(saved) : 'Assembly Runner needs NASM, ALINK and OllyDbg';
    for (;;) {
      const answer = await vscode.window.showQuickPick([download, choose], {
        title,
        // The user goes to the browser and comes back.
        ignoreFocusOut: true,
      });
      if (!answer) {
        return undefined;
      }
      if (answer === download) {
        await vscode.env.openExternal(vscode.Uri.parse(toolsUrl));
        title = 'When the download is unzipped, choose its folder';
        continue;
      }
      const picked = await vscode.window.showOpenDialog({
        title: 'Choose the folder that contains nasm and ollydbg',
        openLabel: 'Use This Folder',
        canSelectFiles: false,
        canSelectFolders: true,
      });
      if (picked) {
        const path = findTools(picked[0].fsPath, needed);
        if (path) {
          await settings.update('asm.executablePath', path, vscode.ConfigurationTarget.Global);
          return path;
        }
        title = missing(picked[0].fsPath);
      }
    }
  }

  /** Deletes the build files of these sources, if the settings say so. */
  private async deleteFiles(sources: string[], kinds: ('lst' | 'obj' | 'exe')[]) {
    const names = {
      lst: 'asm.deleteLstFileAfterRun',
      obj: 'asm.deleteObjFileAfterRun',
      exe: 'asm.deleteExeFileAfterRun',
    };
    for (const source of sources) {
      const settings = vscode.workspace.getConfiguration(undefined, vscode.Uri.file(source));
      const files = outputFiles(source);
      for (const kind of kinds.filter((name) => settings.get(names[name], true))) {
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

async function insertTemplate() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    void vscode.window.showInformationMessage('Open a file first.');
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
  const everything = document.validateRange(new vscode.Range(0, 0, document.lineCount, 0));
  await editor.edit((edit) => edit.replace(everything, template));
  if (document.isUntitled) {
    // It has no name yet that says what it is.
    await vscode.languages.setTextDocumentLanguage(document, 'nasm32');
    void vscode.window.showInformationMessage(
      'To run it, save the file with a name like main.asm.',
    );
  }
}
