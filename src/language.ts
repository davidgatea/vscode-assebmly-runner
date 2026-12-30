import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import * as vscode from 'vscode';
import { cleanToolsPath } from './build';
import { helpFor } from './help';
import { readSources, sameName, type Source } from './modules';
import { findDefinition } from './symbols';
import { wordAt, type Word } from './words';

/** The help when the mouse is on a word, and the jump to the line that defines a name. */
export class LanguageHelp implements vscode.HoverProvider, vscode.DefinitionProvider {
  constructor(context: vscode.ExtensionContext) {
    // Only this language: another extension for assembly can have its own help.
    const selector = { language: 'nasm32' };
    context.subscriptions.push(
      vscode.languages.registerHoverProvider(selector, this),
      vscode.languages.registerDefinitionProvider(selector, this),
    );
  }

  async provideHover(document: vscode.TextDocument, position: vscode.Position) {
    const word = wordAt(document.lineAt(position).text, position.character);
    if (!word) {
      return undefined;
    }
    const markdown = new vscode.MarkdownString();
    const found = await define(document, position, word);
    if (found) {
      markdown.appendCodeblock([...found.comment, found.text].join('\n'), 'nasm32');
      markdown.appendText(`${basename(found.file)}, line ${found.line}`);
    } else {
      const help = helpFor(word);
      if (!help) {
        return undefined;
      }
      markdown.appendMarkdown(help.replaceAll('```nasm\n', '```nasm32\n'));
    }
    const { line } = position;
    return new vscode.Hover(markdown, new vscode.Range(line, word.start, line, word.end));
  }

  async provideDefinition(document: vscode.TextDocument, position: vscode.Position) {
    const word = wordAt(document.lineAt(position).text, position.character);
    const found = word && (await define(document, position, word));
    if (!found) {
      return undefined;
    }
    const place = new vscode.Position(found.line - 1, found.column);
    const uri = sameName(found.file, document.fileName)
      ? document.uri
      : vscode.Uri.file(found.file);
    return new vscode.Location(uri, place);
  }
}

async function define(document: vscode.TextDocument, position: vscode.Position, word: Word) {
  if (word.kind !== 'name') {
    return undefined;
  }
  const source = { file: document.fileName, code: document.getText() };
  const isFile = document.uri.scheme === 'file';
  return findDefinition(word.text, source, position.line + 1, {
    include: (path) => (isFile ? readInclude(path, document) : Promise.resolve(undefined)),
    others: () => (isFile ? readFolder(dirname(document.fileName)) : Promise.resolve([])),
  });
}

/** The text of a file as it is in the editor, also when it is not saved yet. */
function openText(file: string): string | undefined {
  const documents = vscode.workspace.textDocuments;
  return documents.find(({ fileName }) => sameName(fileName, file))?.getText();
}

/** NASM looks for an include file next to the main file, and then in its own folder. */
async function readInclude(path: string, document: vscode.TextDocument) {
  const tools = vscode.workspace.getConfiguration('', document).get('asm.executablePath', '');
  const root = cleanToolsPath(tools);
  for (const folder of [dirname(document.fileName), ...(root ? [join(root, 'nasm')] : [])]) {
    const file = resolve(folder, path);
    const code = openText(file) ?? (await readFile(file, 'utf8').catch(() => undefined));
    if (code !== undefined) {
      return { file, code };
    }
  }
  return undefined;
}

async function readFolder(folder: string): Promise<Source[]> {
  const sources = await readSources(folder).catch(() => []);
  return sources.map(({ file, code }) => ({ file, code: openText(file) ?? code }));
}
