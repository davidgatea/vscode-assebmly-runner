# Assembly Runner

Write 32-bit NASM programs in VS Code, run them in the terminal and debug them in OllyDbg.

![A program in VS Code, with its output in the terminal](images/run.png)

- **Run** a program with `F6` and type its input in the terminal.
- **Debug** it in OllyDbg with `F5`.
- **See every error** on its line, and fix the common ones with one click.
- **Know why a program crashed**, and on which line.
- **Get help on hover** for instructions, registers, C functions and your own variables.
- **Read your code easily**: instructions, registers, numbers and text have their own colors.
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

`Ctrl+/` turns the selected lines into comments, and back.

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

## Help on hover

Hold the mouse over a word to see what it is:

- an instruction: what it does, an example and the flags it changes
- a register, a size or a line such as `resd`
- a C function such as `printf`: how to call it
- a number: its value in decimal, hex and binary
- your own variable, label or macro: the line that defines it

![Help for the div instruction](images/hover.png)

`Ctrl+click` or `F12` on a name jumps to the line that defines it, also in another file.

## Crashes

If a program crashes after `F6`, the terminal says why, and the line is underlined in the code. Hold the mouse over the line to read the reason again. It goes away at the next run.

![A program that divided by zero, with the reason in the terminal](images/crash.png)

Windows does not always say where a program crashed. Then you see only the reason. While you debug with `F5`, OllyDbg stops at the crash instead.

## Errors

Errors and warnings are underlined in the code and listed in the **Problems** panel. The full output of NASM and ALINK is in the **Output** panel, under **Assembly Runner**.

To fix one, click the red line and press `Ctrl+.`, or click the lightbulb. If the extension knows what is missing, the first item adds it for you. Then press `F5` or `F6` again.

![The lightbulb menu on a line with a missing import](images/errors.png)

| Message                                            | What to do                                                                                                       |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Add "global start" and "start:"                    | The program must say where it begins. The template on `F7` shows how.                                            |
| Add "bits 32"                                      | Without this line NASM makes 16-bit code, and the program crashes when it starts.                                |
| Add "extern printf" and "import printf msvcrt.dll" | A C function needs both lines.                                                                                   |
| Write "dword [total]"                              | NASM cannot tell how many bytes to use. The fix takes the size from the line that defines the variable.          |
| Write "call [printf]"                              | A function from a DLL needs the brackets. Without them the program builds, but crashes.                          |
| Add "extern double"                                | The function is in another file of your program, so this file must ask for it.                                   |
| Add "global double" to double.asm                  | The other file has the function, but does not share it yet.                                                      |
| Write "; link: double.asm"                         | More than one file has the same function. See [Programs made of several files](#programs-made-of-several-files). |
| Open and run main.asm                              | The open file is only a part of a program. Press `F5` or `F6` in the file that has `start:`.                     |
| Close the program: its .exe is in use              | The program is still running. Close it or press `Ctrl+Alt+M`.                                                    |
| Save the file as UTF-8 without BOM                 | The file starts with a hidden mark that NASM cannot read. The lightbulb removes it.                              |
| Rename the file without diacritics                 | NASM cannot open files with letters such as `ș` or `ț` in the name. Folders can have them.                       |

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
- If you have another extension for assembly, VS Code uses the colors of only one. To choose, click the language at the bottom right (such as **NASM 32-bit**), then **Configure File Association for '.asm'**. `F5`, `F6` and the lightbulb work with both. Help on hover and `Ctrl+click` need **NASM 32-bit**.
- If `F5` and `F6` do nothing while the cursor is in the terminal, check your `terminal.integrated.commandsToSkipShell` setting. If you have your own list, add `asm.debug` and `asm.run` to it.

## Help

Found a bug or missing something? [Open an issue](https://github.com/davidgatea/vscode-assebmly-runner/issues) with your code and the text from the **Output** panel.

The [change log](CHANGELOG.md) lists what is new. To work on the extension, read [CONTRIBUTING.md](CONTRIBUTING.md).
