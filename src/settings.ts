import * as vscode from 'vscode';
import { cleanToolsPath } from './build';

/** What the user chose for a setting. Its default does not count, and a wrong kind of value neither. */
function chosen<T>(
  name: string,
  isRight: (value: unknown) => value is T,
  scope?: vscode.ConfigurationScope,
): T | undefined {
  const found = vscode.workspace.getConfiguration(undefined, scope).inspect(name);
  return [found?.workspaceFolderValue, found?.workspaceValue, found?.globalValue].find(isRight);
}

const isText = (value: unknown) => typeof value === 'string';
const isSwitch = (value: unknown) => typeof value === 'boolean';
const isList = (value: unknown): value is unknown[] => Array.isArray(value);

/** The tools folder that the user chose, or an empty text. The second name is from before 0.6.0. */
export function toolsFolder(scope?: vscode.ConfigurationScope): string {
  const names = ['asm.toolsFolder', 'asm.executablePath'];
  const folders = names.map((name) => cleanToolsPath(chosen(name, isText, scope) ?? ''));
  return folders.find((folder) => folder) ?? '';
}

/** Whether a program is debugged in the terminal of VS Code, and not in a window of its own. */
export function debugInTerminal(scope?: vscode.ConfigurationScope): boolean {
  return chosen('asm.debugInTerminal', isSwitch, scope) ?? true;
}

/** Whether a program has a console while it is debugged. */
export function debugConsole(scope?: vscode.ConfigurationScope): boolean {
  return (
    chosen('asm.debugConsole', isSwitch, scope) ??
    chosen('asm.showTerminalInDebugMode', isSwitch, scope) ??
    true
  );
}

export type BuildFile = 'lst' | 'obj' | 'exe';

/** Whether a kind of build file stays when the program has ended. */
export function keepsFile(kind: BuildFile, scope?: vscode.ConfigurationScope): boolean {
  const old = {
    lst: 'asm.deleteLstFileAfterRun',
    obj: 'asm.deleteObjFileAfterRun',
    exe: 'asm.deleteExeFileAfterRun',
  };
  const kept = chosen('asm.keepFiles', isList, scope);
  return kept ? kept.includes(kind) : chosen(old[kind], isSwitch, scope) === false;
}
