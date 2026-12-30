import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import * as vscode from 'vscode';
import {
  alink,
  build,
  cleanToolsPath,
  missingTools,
  nasm,
  ollydbg,
  outputFiles,
  type BuildResult,
} from './build';
import type { Problem } from './messages';
import { openOllyDbg, stopProgram, stopTree } from './processes';
import { template } from './template';

export function activate(context: vscode.ExtensionContext) {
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

  private readonly problems = vscode.languages.createDiagnosticCollection('asm');
  private readonly output = vscode.window.createOutputChannel('Assembly Runner');
  private terminal?: vscode.Terminal;
  /** Every .exe file that was started. One can still be starting when Stop looks for it. */
  private readonly programs: Set<string>;
  /** The open OllyDbg. `closed` is done when it is gone and its files are deleted. */
  private debugger?: { pid?: number; closed: Promise<void> };
  private busy = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    // Remembered, so that Stop still works after VS Code reloads.
    this.programs = new Set(context.workspaceState.get<string[]>('programs'));
    context.subscriptions.push(
      this.problems,
      this.output,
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
    const { source, exe } = built;
    await this.deleteFiles(source, ['lst', 'obj']);

    if (this.terminal && !this.terminal.exitStatus) {
      // Escape clears what is typed on the line, so that it does not run.
      this.terminal.sendText('\u001b', false);
      this.terminal.sendText('cls');
    } else {
      // Always PowerShell: the command below does not work in cmd or Git Bash.
      this.terminal = vscode.window.createTerminal({
        name: 'Assembly',
        shellPath: 'powershell.exe',
        shellArgs: ['-NoLogo', '-NoProfile'],
        isTransient: true,
      });
    }
    this.terminal.show();
    this.updateOwnTerminal();
    // In its own folder, as in OllyDbg, so that the program finds its files there.
    this.terminal.sendText(
      `Set-Location -LiteralPath ${quote(dirname(exe))}; & ${quote(`.\\${basename(exe)}`)}`,
    );
  }

  private async debug() {
    const built = await this.build([nasm, alink, ollydbg], (settings) =>
      settings.get('asm.showTerminalInDebugMode', true),
    );
    if (!built) {
      return;
    }
    const { source, exe, root } = built;
    const { pid, closed } = openOllyDbg(join(root, ollydbg), exe);
    const session = {
      pid,
      closed: closed
        .catch((error: Error) => {
          void vscode.window.showErrorMessage(`OllyDbg could not start: ${error.message}`);
        })
        .then(() => this.deleteFiles(source, ['lst', 'obj', 'exe']))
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
  ): Promise<{ source: vscode.Uri; exe: string; root: string } | undefined> {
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
      const result = await build(document.fileName, root, { consoleWindow });
      this.report(result);
      if (!result.ok) {
        await this.deleteFiles(document.uri, ['lst', 'obj']);
        return undefined;
      }
      return { source: document.uri, exe, root };
    } catch (error) {
      void vscode.window.showErrorMessage(`The build could not start: ${String(error)}`);
      return undefined;
    }
  }

  private report({ ok, problems, log }: BuildResult) {
    this.output.clear();
    this.output.append(log);
    this.problems.clear();
    for (const file of new Set(problems.map((problem) => problem.file))) {
      const inFile = problems.filter((problem) => problem.file === file);
      this.problems.set(vscode.Uri.file(file), inFile.map(toDiagnostic));
    }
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
    const typed = await vscode.window.showInputBox({
      title: 'Assembly tools folder',
      prompt: 'The folder that contains the nasm and ollydbg folders.',
      placeHolder: 'C:\\asm_tools',
      value: saved,
      ignoreFocusOut: true,
      validateInput: (value) => {
        const path = cleanToolsPath(value);
        const missing = path ? missingTools(path, needed) : [];
        return missing.length > 0 ? `Not found in this folder: ${missing.join(', ')}` : undefined;
      },
    });
    const path = cleanToolsPath(typed ?? '');
    if (!path) {
      return undefined;
    }
    await settings.update('asm.executablePath', path, vscode.ConfigurationTarget.Global);
    return path;
  }

  /** Deletes the build files that the settings say to delete. */
  private async deleteFiles(source: vscode.Uri, kinds: ('lst' | 'obj' | 'exe')[]) {
    const settings = vscode.workspace.getConfiguration(undefined, source);
    const files = outputFiles(source.fsPath);
    const names = {
      lst: 'asm.deleteLstFileAfterRun',
      obj: 'asm.deleteObjFileAfterRun',
      exe: 'asm.deleteExeFileAfterRun',
    };
    for (const kind of kinds) {
      if (settings.get(names[kind], true)) {
        try {
          await rm(files[kind], { force: true, maxRetries: 10, retryDelay: 100 });
        } catch (error) {
          this.output.appendLine(`Could not delete ${files[kind]}: ${String(error)}`);
        }
      }
    }
  }
}

/** A PowerShell string. It also ends at a curly quote, and doubling a quote keeps it as text. */
function quote(text: string): string {
  return `'${text.replace(/['‘’‚‛]/g, '$&$&')}'`;
}

function toDiagnostic({ line, message, severity }: Problem): vscode.Diagnostic {
  return new vscode.Diagnostic(
    new vscode.Range(line - 1, 0, line - 1, 1000),
    message,
    severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
  );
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
    void vscode.window.showInformationMessage(
      'To run it, save the file with a name like main.asm.',
    );
  }
}
