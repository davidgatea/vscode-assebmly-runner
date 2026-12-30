import { readFile, writeFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import { fixTitle, hasMark, insertions, isDone, lineOf, replacement, type Fix } from './fixes';
import type { Problem } from './messages';
import { sameName } from './modules';
import { whenFree } from './processes';

const removeMark = 'asm.removeMark';

/** The errors of the last build: the red lines in the editor and the lightbulb that fixes them. */
export class ProblemList implements vscode.CodeActionProvider {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('asm');
  private problems: Problem[] = [];

  constructor(context: vscode.ExtensionContext) {
    context.subscriptions.push(
      this.diagnostics,
      // Every file, because another extension can have its own language for assembly.
      vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, this, {
        providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
      }),
      vscode.commands.registerCommand(removeMark, (file: string) => this.removeMark(file)),
      vscode.workspace.onDidChangeTextDocument((event) => this.follow(event)),
    );
  }

  show(problems: Problem[]) {
    this.problems = problems;
    this.diagnostics.clear();
    for (const file of new Set(problems.map((problem) => problem.file))) {
      const inFile = problems.filter((problem) => problem.file === file);
      this.diagnostics.set(vscode.Uri.file(file), inFile.map(toDiagnostic));
    }
  }

  /**
   * Shows one more and scrolls to it. It does nothing if its line is not `text` any more, because the
   * user has changed the file.
   */
  add(problem: Problem, text: string | undefined) {
    const { file, line } = problem;
    const isHere = ({ fileName }: vscode.TextDocument) => sameName(fileName, file);
    const document = vscode.workspace.textDocuments.find(isHere);
    if (document && text !== undefined && lineOf(document.getText(), line) !== text) {
      return;
    }
    this.show([...this.problems, problem]);
    const editor = vscode.window.visibleTextEditors.find((other) => isHere(other.document));
    editor?.revealRange(
      new vscode.Range(line - 1, 0, line - 1, 0),
      vscode.TextEditorRevealType.InCenterIfOutsideViewport,
    );
  }

  async provideCodeActions(document: vscode.TextDocument, range: vscode.Range) {
    const actions = this.problems
      .filter(({ file }) => sameName(file, document.fileName))
      .filter(({ line }) => line - 1 >= range.start.line && line - 1 <= range.end.line)
      .flatMap((problem) =>
        (problem.fixes ?? []).map((fix) => createAction(problem, fix, document.fileName)),
      );
    const all = (await Promise.all(actions)).filter((action) => action !== undefined);
    // A crash can have the same fix as a warning on its line.
    return all.filter(({ title }, i) => all.findIndex((other) => other.title === title) === i);
  }

  /** Keeps the errors on their lines while the user types, and drops the ones that are solved. */
  private follow({ document, contentChanges }: vscode.TextDocumentChangeEvent) {
    const isHere = ({ file }: { file: string }) => sameName(file, document.fileName);
    const code = document.getText();
    const problems = this.problems
      .map((problem) => {
        const moved = isHere(problem) ? linesAdded(contentChanges, problem.line - 1) : 0;
        return moved === 0 ? problem : { ...problem, line: problem.line + moved };
      })
      .filter(({ fixes, line }) => !fixes?.some((fix) => isHere(fix) && isDone(fix, code, line)));
    if (problems.length < this.problems.length || problems.some((p, i) => p !== this.problems[i])) {
      this.show(problems);
    }
  }

  private async removeMark(file: string) {
    const document = vscode.workspace.textDocuments.find((other) => sameName(other.fileName, file));
    if (document?.isDirty && !(await document.save())) {
      return;
    }
    const bytes = await readFile(file);
    if (hasMark(bytes)) {
      await whenFree(() => writeFile(file, bytes.subarray(3)));
    }
    const isSolved = (fix: Fix) => 'removeMark' in fix && sameName(fix.file, file);
    this.show(this.problems.filter(({ fixes }) => !fixes?.some(isSolved)));
  }
}

async function createAction(problem: Problem, fix: Fix, shownIn: string) {
  const target = await vscode.workspace.openTextDocument(fix.file);
  const code = target.getText();
  const title = fixTitle(fix, code, shownIn);
  const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
  action.diagnostics = [toDiagnostic(problem)];
  action.isPreferred = problem.fixes?.length === 1;
  if ('removeMark' in fix) {
    action.command = { command: removeMark, title, arguments: [fix.file] };
    return action;
  }
  action.edit = new vscode.WorkspaceEdit();
  if ('put' in fix) {
    const place = replacement(fix, code, problem.line);
    if (!place) {
      return undefined;
    }
    const line = problem.line - 1;
    action.edit.replace(target.uri, new vscode.Range(line, place.from, line, place.to), fix.put);
  } else {
    for (const { offset, text } of insertions(code, fix.add) ?? []) {
      action.edit.insert(target.uri, target.positionAt(offset), text);
    }
  }
  return action;
}

/** How many lines the changes add above a line. */
function linesAdded(
  changes: readonly vscode.TextDocumentContentChangeEvent[],
  line: number,
): number {
  return changes
    .filter(({ range: { end } }) => end.line < line || (end.line === line && end.character === 0))
    .map(({ range, text }) => text.split('\n').length - 1 - (range.end.line - range.start.line))
    .reduce((sum, added) => sum + added, 0);
}

function toDiagnostic({ line, message, severity }: Problem): vscode.Diagnostic {
  return new vscode.Diagnostic(
    new vscode.Range(line - 1, 0, line - 1, 1000),
    message,
    severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
  );
}
