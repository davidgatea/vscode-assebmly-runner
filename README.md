# Assembly Runner

Write 32-bit NASM programs in VS Code, run them in the terminal and debug them in OllyDbg.

![Setting the tools folder and debugging a program](images/usage.gif)

- **Run** a program with `F6` and type its input in the terminal.
- **Debug** it in OllyDbg with `F5`.
- **See every error** on its line, with advice for the common ones.
- **Start quickly** with a template on `F7`.

## Getting started

You need Windows. The tools do not run on other systems.

1. Create a file with a name like `main.asm`, open it in VS Code and paste this program:

   ```nasm
   bits 32
   global start

   extern exit, printf, scanf
   import exit msvcrt.dll
   import printf msvcrt.dll
   import scanf msvcrt.dll

   segment data use32 class=data
       n        dd 0
       question db "n = ", 0
       format   db "%d", 0
       answer   db "Twice n is %d", 10, 0

   segment code use32 class=code
   start:
       push dword question
       call [printf]
       add esp, 4

       push dword n
       push dword format
       call [scanf]
       add esp, 4 * 2

       mov eax, [n]
       add eax, eax

       push eax
       push dword answer
       call [printf]
       add esp, 4 * 2

       push dword 0
       call [exit]
   ```

2. Press `F6`. The first time, the extension asks for NASM, ALINK and OllyDbg:
   - **Download the tools** opens [ASM_tools.zip](https://www.cs.ubbcluj.ro/~vancea/asc/files/ASM_tools.zip) in your browser. Unzip it, for example to `C:\`.
   - **Choose the tools folder** then asks where it is.
3. Type a number in the terminal and press `Enter`.

To change the tools folder later, open the settings and search for **Asm: Executable Path**.

## Commands

They work in `.asm` and `.nasm` files. You can also use the buttons at the top right of the editor, the right-click menu or the Command Palette.

| Command           | Key          | What it does                                               |
| ----------------- | ------------ | ---------------------------------------------------------- |
| Debug Code        | `F5`         | Saves and builds the file, then opens it in OllyDbg        |
| Run Code          | `F6`         | Saves and builds the file, then runs it in the terminal    |
| Assembly Template | `F7`         | Replaces the file with a starter program                   |
| Stop debugging    | `Ctrl+Alt+M` | Closes OllyDbg and stops the program that was started last |

The program starts in the folder of its source file, so `fopen` finds the files that are next to it.

## Programs made of several files

Press `F5` or `F6` in the file that has `start:`. If it uses a function or a variable from another file in the same folder, that file is saved, built and linked too.

In `main.asm`:

```nasm
extern double
; ...
call double
```

In `double.asm`:

```nasm
bits 32
global double

segment code use32 public code
double:
    add eax, eax
    ret
```

If more than one file has `global double`, the extension does not guess. Choose one with a comment in `main.asm`:

```nasm
; link: double.asm
```

NASM ignores this line, so the program still works everywhere else. The **Output** panel shows which files were linked.

## Debugging

`F5` opens OllyDbg and a black console window. The program is paused at `start:`.

| Key in OllyDbg | What it does                                      |
| -------------- | ------------------------------------------------- |
| `F8`           | Runs one instruction and steps over calls         |
| `F7`           | Runs one instruction and steps into calls         |
| `F2`           | Adds or removes a breakpoint on the selected line |
| `F9`           | Runs the program until a breakpoint or the end    |

`printf` and `scanf` use the console window, not OllyDbg. When the program waits for input, click the console window, type the value and press `Enter`.

## Errors

Errors and warnings are underlined in the code and listed in the **Problems** panel. The full output of NASM and ALINK is in the **Output** panel, under **Assembly Runner**.

![Two errors in the code and in the Problems panel](images/errors.png)

| Message                                 | What to do                                                                                                                             |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Add "global start" and a "start:" label | The program must say where it begins. The template on `F7` shows how.                                                                  |
| Add "import printf msvcrt.dll"          | A C function needs both `extern` and `import`. Your own function needs `extern` where you use it and `global` in the file that has it. |
| Write "; link: double.asm"              | More than one file has the same function. See [Programs made of several files](#programs-made-of-several-files).                       |
| Open and run main.asm                   | The open file is only a part of a program. Press `F5` or `F6` in the file that has `start:`.                                           |
| Close the program: its .exe is in use   | The program is still running. Close it or press `Ctrl+Alt+M`.                                                                          |
| Save the file as UTF-8 without BOM      | Click **UTF-8 with BOM** at the bottom right of VS Code, then choose **Save with Encoding** and **UTF-8**.                             |
| Rename the file without diacritics      | NASM cannot open files with letters such as `ș` or `ț` in the name. Folders can have them.                                             |

## Settings

| Setting                                 | Default | What it does                                       |
| --------------------------------------- | ------- | -------------------------------------------------- |
| `asm.executablePath`                    |         | The assembly tools folder                          |
| `asm.showTerminalInDebugMode`           | `true`  | Gives the program a console window while you debug |
| `asm.showRunCommandInEditorContextMenu` | `true`  | Turns on `F5`, `F6`, `F7` and the right-click menu |
| `asm.deleteLstFileAfterRun`             | `true`  | Deletes the `.lst` file after running or debugging |
| `asm.deleteObjFileAfterRun`             | `true`  | Deletes the `.obj` file after running or debugging |
| `asm.deleteExeFileAfterRun`             | `true`  | Deletes the `.exe` file after debugging            |

## Good to know

- Only 32-bit programs for NASM work. MASM, TASM and 16-bit DOS programs do not.
- Only files in the same folder are linked. For a file in another folder, use `%include`. Assembly together with C is not supported.
- The extension does not color the code. For that, install any extension for NASM or x86 assembly.
- If `F5` and `F6` do nothing while the cursor is in the terminal, check your `terminal.integrated.commandsToSkipShell` setting. If you have your own list, add `asm.debug` and `asm.run` to it.

## Help

Found a bug or missing something? [Open an issue](https://github.com/davidgatea/vscode-assebmly-runner/issues) with your code and the text from the **Output** panel.

The [change log](CHANGELOG.md) lists what is new. To work on the extension, read [CONTRIBUTING.md](CONTRIBUTING.md).
