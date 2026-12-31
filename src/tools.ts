import { basename, join } from 'node:path';
import * as vscode from 'vscode';
import { findTools, missingTools } from './build';
import { toolsFolder } from './settings';
import { installedTools, installTools, plainPath, toolsZip } from './setup';

/** Finds NASM, ALINK and OllyDbg, and helps to get them. */
export class Tools {
  private readonly storage: string;
  /** The same folders with plain letters. Asking Windows takes a moment. */
  private readonly plain = new Map<string, Promise<string>>();
  private readonly reported = new Set<string>();

  constructor(context: vscode.ExtensionContext) {
    this.storage = context.globalStorageUri.fsPath;
    this.tellStartPage(this.find());
  }

  /** The folder with the tools that a file is built with, if it is there. */
  find(file?: vscode.Uri, needed?: string[]): string | undefined {
    const folders = [
      // The tools can come with a portable VS Code inside their folder.
      join(__dirname, '../../../../../..'),
      toolsFolder(file),
      installedTools(this.storage),
    ];
    return folders.find((folder) => folder && missingTools(folder, needed).length === 0);
  }

  /** Ticks the first step on the start page when the tools are there. */
  private tellStartPage(found: string | undefined) {
    void vscode.commands.executeCommand('setContext', 'asm.hasTools', found !== undefined);
  }

  /** As `find`, but asks the user when the tools are not there. */
  async get(file: vscode.Uri, needed: string[]): Promise<string | undefined> {
    const chosen = toolsFolder(file);
    const problem =
      chosen && missingTools(chosen, needed).length > 0 ? notFound(chosen, needed) : '';
    const found = this.find(file, needed) ?? (await this.ask(needed, problem));
    if (!found) {
      return undefined;
    }
    this.tellStartPage(found);
    if (problem && found === installedTools(this.storage) && !this.reported.has(chosen)) {
      this.reported.add(chosen);
      void vscode.window.showWarningMessage(`${problem}. The installed tools are used instead.`);
    }
    const plain = this.plain.get(found) ?? plainPath(found);
    this.plain.set(found, plain);
    return plain;
  }

  /** Installs the tools, for someone who did not start a program yet. */
  async install(): Promise<void> {
    const found = this.find();
    if (found) {
      void vscode.window.showInformationMessage(`The tools are already in ${found}.`);
      return;
    }
    let done: string | undefined;
    try {
      done = await this.download();
    } catch (error) {
      done = await this.ask(undefined, notInstalled(error));
    }
    if (done) {
      this.tellStartPage(done);
      void vscode.window.showInformationMessage(
        'The tools are ready. Press F6 in an assembly file to run it.',
      );
    }
  }

  /** Lets the user choose a folder that has the tools already. */
  async choose(needed?: string[]): Promise<{ path?: string; problem?: string } | undefined> {
    const picked = await vscode.window.showOpenDialog({
      title: 'Choose the folder that contains nasm and ollydbg',
      openLabel: 'Use This Folder',
      canSelectFiles: false,
      canSelectFolders: true,
    });
    if (!picked) {
      return undefined;
    }
    const path = findTools(picked[0].fsPath, needed);
    if (!path) {
      return { problem: notFound(picked[0].fsPath, needed) };
    }
    await vscode.workspace
      .getConfiguration()
      .update('asm.toolsFolder', path, vscode.ConfigurationTarget.Global);
    return { path };
  }

  /** Asks how to get the tools, until they are there or the user presses Escape. */
  async ask(needed?: string[], problem = ''): Promise<string | undefined> {
    const { host } = new URL(toolsZip.url);
    const install = {
      label: '$(cloud-download) Install the tools',
      detail: `Downloads them from ${host} (10 MB). They are used only by this extension.`,
    };
    const choose = {
      label: '$(folder-opened) Choose the tools folder...',
      detail: 'If you have them already: the folder that contains nasm and ollydbg.',
    };
    const browse = {
      label: '$(link-external) Download with the browser',
      detail: `Unzip ${basename(toolsZip.url)}, then choose its folder here.`,
    };
    const items = [install, choose];
    let title = problem || 'Assembly Runner needs NASM, ALINK and OllyDbg';
    for (;;) {
      const answer = await vscode.window.showQuickPick(items, {
        title,
        // The user can go to the browser and come back.
        ignoreFocusOut: true,
      });
      if (answer === install) {
        try {
          return await this.download();
        } catch (error) {
          title = notInstalled(error);
          if (!items.includes(browse)) {
            items.push(browse);
          }
        }
      } else if (answer === browse) {
        await vscode.env.openExternal(vscode.Uri.parse(toolsZip.url));
        title = 'When the download is unzipped, choose its folder';
      } else if (answer === choose) {
        const chosen = await this.choose(needed);
        if (chosen?.path) {
          return chosen.path;
        }
        title = chosen?.problem ?? title;
      } else {
        return undefined;
      }
    }
  }

  /** Downloads the tools and shows how far it is. Gives nothing if the user cancels. */
  private async download(): Promise<string | undefined> {
    const options = {
      location: vscode.ProgressLocation.Notification,
      title: 'Installing the assembly tools',
      cancellable: true,
    };
    return vscode.window.withProgress(options, async (progress, token) => {
      const cancel = new AbortController();
      token.onCancellationRequested(() => cancel.abort());
      let shown = 0;
      const onProgress = (part: number) => {
        progress.report({ increment: (part - shown) * 100 });
        shown = part;
      };
      try {
        return await installTools(this.storage, toolsZip, { signal: cancel.signal, onProgress });
      } catch (error) {
        if (cancel.signal.aborted) {
          return undefined;
        }
        throw error;
      }
    });
  }
}

function notFound(folder: string, needed?: string[]): string {
  return `Not found in ${folder}: ${missingTools(folder, needed).join(', ')}`;
}

function notInstalled(error: unknown): string {
  return `The tools could not be installed: ${error instanceof Error ? error.message : String(error)}`;
}
