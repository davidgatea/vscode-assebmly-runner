# Contributing

You need Windows, Node.js 22 or newer, and the [assembly tools](https://www.cs.ubbcluj.ro/~vancea/asc/files/ASM_tools.zip).

```sh
npm install
set ASM_TOOLS=C:\asm_tools
npm test
```

In PowerShell, the second line is `$env:ASM_TOOLS = 'C:\asm_tools'`. To try your changes by hand, run `npm run package` and install the `.vsix` file with **Extensions: Install from VSIX...**.

## Code

| File               | What it does                                               |
| ------------------ | ---------------------------------------------------------- |
| `src/extension.ts` | The commands, the terminal and everything else in VS Code  |
| `src/build.ts`     | Builds a program with NASM and ALINK                       |
| `src/modules.ts`   | Finds the other files that a program needs                 |
| `src/messages.ts`  | Turns the output of NASM and ALINK into errors with a line |
| `src/fixes.ts`     | Works out where the lines of a one-click fix go            |
| `src/problems.ts`  | Shows the errors in VS Code, with their fixes              |
| `src/msvcrt.ts`    | The C functions that a program can import                  |
| `src/processes.ts` | Starts and stops programs and OllyDbg                      |
| `src/template.ts`  | The program that `F7` inserts                              |
| `syntaxes/`        | The colors, the brackets and the sign for comments         |

Only `extension.ts` and `problems.ts` use the VS Code API, so the rest can be tested without VS Code.

## Tests

| Command                    | What it does                                               |
| -------------------------- | ---------------------------------------------------------- |
| `npm run lint`             | Checks the code and its formatting                         |
| `npm run format`           | Fixes the formatting                                       |
| `npm run test:unit`        | Builds real programs with NASM and ALINK                   |
| `npm run test:integration` | Tries the commands in a separate copy of VS Code           |
| `npm test`                 | Compiles, then does all of the above except the formatting |

Set `VSCODE_VERSION` to `1.83.0` or `stable` to choose the VS Code version. GitHub runs the tests on both for every pull request.

## Publishing

1. Update `version` in `package.json`, and `CHANGELOG.md`.
2. Merge to `main` first: the pictures in the README are loaded from there.
3. Run `npm test` and `npm run package`.
4. Upload the `.vsix` file on the [publisher page](https://marketplace.visualstudio.com/manage/publishers/GateaDavid).
