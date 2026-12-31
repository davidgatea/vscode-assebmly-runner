# Contributing

You need Windows, Node.js 22 or newer, and the [assembly tools](https://www.cs.ubbcluj.ro/~vancea/asc/files/ASM_tools.zip).

```sh
npm install
set ASM_TOOLS=C:\asm_tools
npm test
```

In PowerShell, the second line is `$env:ASM_TOOLS = 'C:\asm_tools'`. To try your changes by hand, run `npm run package` and install the `.vsix` file with **Extensions: Install from VSIX...**.

## Code

| File                  | What it does                                                       |
| --------------------- | ------------------------------------------------------------------ |
| `src/extension.ts`    | The commands, the terminal and everything else in VS Code          |
| `src/tools.ts`        | Finds the tools, or asks the user how to get them                  |
| `src/setup.ts`        | Downloads and unzips the tools                                     |
| `src/settings.ts`     | Reads the settings, also by their old names                        |
| `src/build.ts`        | Builds a program with NASM and ALINK                               |
| `src/modules.ts`      | Finds the other files that a program needs                         |
| `src/messages.ts`     | Turns the output of NASM and ALINK into errors with a line         |
| `src/sizes.ts`        | Works out which size is missing, such as `dword`                   |
| `src/fixes.ts`        | Works out where a one-click fix goes                               |
| `src/problems.ts`     | Shows the errors in VS Code, with their fixes                      |
| `src/listing.ts`      | Finds the source line of an address in the program                 |
| `src/crashes.ts`      | Says why a program crashed                                         |
| `src/shell.ts`        | Lets the terminal talk to the extension                            |
| `src/attach.ts`       | Makes a program wait in the terminal until OllyDbg has it          |
| `src/language.ts`     | Help on hover, `Ctrl+click` and the outline                        |
| `src/help.ts`         | The help for registers, sizes, directives and numbers              |
| `src/instructions.ts` | The help for instructions                                          |
| `src/functions.ts`    | The help for C functions                                           |
| `src/symbols.ts`      | Finds the lines that define names                                  |
| `src/words.ts`        | Splits a line of code into words and numbers                       |
| `src/msvcrt.ts`       | The C functions that a program can import                          |
| `src/processes.ts`    | Starts and stops programs and OllyDbg, and reads the crash reports |
| `src/template.ts`     | The program that `F7` inserts, and the example                     |
| `syntaxes/`           | The colors, the brackets and the sign for comments                 |
| `walkthrough/`        | The texts of the page that helps to start                          |

Only `extension.ts`, `tools.ts`, `settings.ts`, `problems.ts` and `language.ts` use the VS Code API, so the rest can be tested without VS Code.

## Tests

| Command                    | What it does                                               |
| -------------------------- | ---------------------------------------------------------- |
| `npm run lint`             | Checks the code and its formatting                         |
| `npm run format`           | Fixes the formatting                                       |
| `npm run test:unit`        | Builds real programs with NASM and ALINK                   |
| `npm run test:integration` | Tries the commands in a separate copy of VS Code           |
| `npm test`                 | Compiles, then does all of the above except the formatting |

Set `VSCODE_VERSION` to `1.83.0` or `stable` to choose the VS Code version. Set `ASM_TEST_ONLY` to a part of a name, such as `OllyDbg`, to try only those commands. GitHub runs the tests on both for every pull request.

## Publishing

1. Update `version` in `package.json`, and `CHANGELOG.md`.
2. Merge to `main` first: the pictures in the README are loaded from there.
3. Run `npm test` and `npm run package`.
4. Upload the `.vsix` file on the [publisher page](https://marketplace.visualstudio.com/manage/publishers/GateaDavid).
