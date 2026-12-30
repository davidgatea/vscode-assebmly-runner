# Assembly Runner

Write 32-bit NASM programs in VS Code, run them in the terminal and debug them in OllyDbg.

![Usage](images/usage.gif)

## Requirements

- Windows. OllyDbg does not run on other systems.
- The assembly tools: [download ASM_tools.zip](https://www.cs.ubbcluj.ro/~vancea/asc/files/ASM_tools.zip) and unzip it.

The first time you run a program, the extension asks for the tools folder. Give it the folder that contains the `nasm` and `ollydbg` folders. You can change it later in the settings, under **Asm: Executable Path**.

## Usage

Open an `.asm` or `.nasm` file, then use the keys, the buttons at the top right, or the right-click menu.

| Command           | Key          | What it does                                               |
| ----------------- | ------------ | ---------------------------------------------------------- |
| Debug Code        | `F5`         | Builds the file and opens it in OllyDbg                    |
| Run Code          | `F6`         | Builds the file and runs it in the terminal                |
| Assembly Template | `F7`         | Fills the file with a starter program                      |
| Stop debugging    | `Ctrl+Alt+M` | Closes OllyDbg and stops the program that was started last |

While you debug, the program has its own black console window for `printf` and `scanf`. OllyDbg pauses the program at the start: press `F9` in OllyDbg to run it, then type in the console.

Errors and warnings are underlined in the code and listed in the **Problems** panel. The full output of NASM and ALINK is in the **Output** panel, under **Assembly Runner**.

## Settings

| Setting                                 | Default | What it does                                          |
| --------------------------------------- | ------- | ----------------------------------------------------- |
| `asm.executablePath`                    |         | The assembly tools folder                             |
| `asm.showTerminalInDebugMode`           | `true`  | Gives the program a console window while you debug it |
| `asm.showRunCommandInEditorContextMenu` | `true`  | Turns on `F5`, `F6`, `F7` and the right-click menu    |
| `asm.deleteLstFileAfterRun`             | `true`  | Deletes the `.lst` file after running or debugging    |
| `asm.deleteObjFileAfterRun`             | `true`  | Deletes the `.obj` file after running or debugging    |
| `asm.deleteExeFileAfterRun`             | `true`  | Deletes the `.exe` file after debugging               |

## Common problems

- **`Unresolved external start`**: the program needs `global start` and a `start:` label where it begins.
- **`Unresolved external printf`** (or another function): add `import printf msvcrt.dll`.
- **`UTF-8 with BOM`**: NASM cannot read files with this encoding. Click it at the bottom right of VS Code, choose **Save with Encoding** and then **UTF-8**.
- **NASM cannot open the file**: rename it without diacritics such as `ș` or `ț`. Folders can have them.
- **`F5` and `F6` do nothing in the terminal**: if you have your own `terminal.integrated.commandsToSkipShell` setting, add `asm.debug` and `asm.run` to it.
- **Programs made of several `.asm` files** work only with `%include`. Linking several modules, or assembly with C, is not supported yet.
- **MASM, TASM and 16-bit DOS programs** do not work. The code must be written for NASM, with `bits 32`.

## Development

You need Windows and Node.js 22 or newer.

```sh
npm install
set ASM_TOOLS=C:\asm_tools
npm test
```

`npm test` checks the code style, builds real programs with NASM and ALINK, and tries the commands in a separate copy of VS Code. Without `ASM_TOOLS`, the tests that need the tools are skipped or fail.

`npm run package` makes the `.vsix` file.
