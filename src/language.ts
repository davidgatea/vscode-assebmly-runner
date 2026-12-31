import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import * as vscode from 'vscode';
import { nasm } from './build';
import { helpFor } from './help';
import { readSources, sameName, type Source } from './modules';
import { findDefinition, macrosIn, outline, withIncludes, type Item } from './symbols';
import type { Tools } from './tools';
import { wordAt, type Word } from './words';

/** The help when the mouse is on a word, the jump to the line that defines a name, and the outline. */
export class LanguageHelp
  implements vscode.HoverProvider, vscode.DefinitionProvider, vscode.DocumentSymbolProvider
{
  constructor(
    context: vscode.ExtensionContext,
    private readonly tools: Tools,
  ) {
    // Only this language: another extension for assembly can have its own help.
    const selector = { language: 'nasm32' };
    context.subscriptions.push(
      vscode.languages.registerHoverProvider(selector, this),
      vscode.languages.registerDefinitionProvider(selector, this),
      vscode.languages.registerDocumentSymbolProvider(selector, this),
    );
  }

  async provideHover(document: vscode.TextDocument, position: vscode.Position) {
    const word = wordAt(document.lineAt(position).text, position.character);
    if (!word) {
      return undefined;
    }
    const markdown = new vscode.MarkdownString();
    const found = await this.define(document, position, word);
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
    const found = word && (await this.define(document, position, word));
    if (!found) {
      return undefined;
    }
    const place = new vscode.Position(found.line - 1, found.column);
    const uri = sameName(found.file, document.fileName)
      ? document.uri
      : vscode.Uri.file(found.file);
    return new vscode.Location(uri, place);
  }

  async provideDocumentSymbols(document: vscode.TextDocument) {
    const { version } = document;
    const source = { file: document.fileName, code: document.getText() };
    const files = await withIncludes(source, (path) => this.readInclude(path, document));
    if (document.version !== version) {
      // VS Code asks again for the new text.
      return [];
    }
    const macros = files.flatMap(({ code }) => macrosIn(code));
    return outline(source.code, macros).map((item) => symbolOf(document, item));
  }

  private async define(document: vscode.TextDocument, position: vscode.Position, word: Word) {
    if (word.kind !== 'name') {
      return undefined;
    }
    const source = { file: document.fileName, code: document.getText() };
    const isFile = document.uri.scheme === 'file';
    return findDefinition(word.text, source, position.line + 1, {
      include: (path) => this.readInclude(path, document),
      others: () => (isFile ? readFolder(dirname(document.fileName)) : Promise.resolve([])),
    });
  }

  /** NASM looks for an include file next to the main file, and then in its own folder. */
  private async readInclude(path: string, document: vscode.TextDocument) {
    if (document.uri.scheme !== 'file') {
      return undefined;
    }
    const root = this.tools.find(document.uri, [nasm]);
    for (const folder of [dirname(document.fileName), ...(root ? [join(root, 'nasm')] : [])]) {
      const file = resolve(folder, path);
      const code = openText(file) ?? (await readFile(file, 'utf8').catch(() => undefined));
      if (code !== undefined) {
        return { file, code };
      }
    }
    return undefined;
  }
}

const icons = {
  label: vscode.SymbolKind.Function,
  variable: vscode.SymbolKind.Variable,
  structure: vscode.SymbolKind.Struct,
  constant: vscode.SymbolKind.Constant,
  macro: vscode.SymbolKind.Method,
};

function symbolOf(document: vscode.TextDocument, item: Item): vscode.DocumentSymbol {
  const first = document.lineAt(item.line - 1).range;
  const range = first.union(document.lineAt(item.last - 1).range);
  const symbol = new vscode.DocumentSymbol(item.name, '', icons[item.kind], range, first);
  symbol.children = item.children.map((child) => symbolOf(document, child));
  return symbol;
}

/** The text of a file as it is in the editor, also when it is not saved yet. */
function openText(file: string): string | undefined {
  const documents = vscode.workspace.textDocuments;
  return documents.find(({ fileName }) => sameName(fileName, file))?.getText();
}

async function readFolder(folder: string): Promise<Source[]> {
  const sources = await readSources(folder).catch(() => []);
  return sources.map(({ file, code }) => ({ file, code: openText(file) ?? code }));
}
