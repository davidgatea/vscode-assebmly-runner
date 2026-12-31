# Change Log

### 0.7.0 (2026-12-31)

- While you debug, the program is in the terminal of VS Code. You type its input and see its output there, as with `F6`. To give it a separate window as before, turn off `asm.debugInTerminal`.
- Stop also works while the program is still being built.
- When the `.exe` file cannot be replaced because the program is still open, the message says so again.
- Pressing `F6` twice quickly no longer says that the `.exe` is in use while an antivirus program is still checking it.

### 0.6.0 (2026-12-31)

- The extension installs NASM, ALINK and OllyDbg itself. Press `F6` and choose **Install the tools**. You can still choose a folder that you have already.
- A page that helps you start, with an example program. It opens when you install the extension. Later, find it with **Welcome: Open Walkthrough...** in the Command Palette.
- **File > New File...** has a new item, **Assembly Program**.
- `F5` and `F6` also work in a new assembly program that was never saved, and ask where to save it.
- The Outline panel and `Ctrl+Shift+O` list the labels, variables and macros of a file.
- Four settings with shorter names replace the old six: `asm.toolsFolder`, `asm.debugConsole`, `asm.keysAndMenu` and `asm.keepFiles`. The old names still work.
- The tools folder is not shared with your other computers through Settings Sync anymore, because it can be in another place there.
- Files that come with the tools, such as `template.mac`, are now also found when the tools folder has letters such as `ș`, `ț` and `ă` in its path. Drives without short file names still have this problem.

### 0.5.0 (released with 0.6.0)

- When a program crashes, the terminal says why, for example "Division by zero", and the line is underlined in the code.
- Help on hover for instructions, registers, C functions, numbers, and your own variables and labels.
- `Ctrl+click` or `F12` on a name jumps to the line that defines it, also in another file.
- New one-click fixes: a missing size, such as `mov dword [total], 5`, and missing brackets, such as `call [printf]`.
- Removing the hidden mark (BOM) of a file no longer fails when another program is reading the file.
- `F5` and `F6` now also stop the last run when the folder has a short or linked path. Before, the message was that the `.exe` is in use.

### 0.4.0 (2026-12-31)

- Colors for NASM code. A misspelled instruction stays plain, so you see it at once.
- `Ctrl+/` turns lines into comments, and back.
- One-click fixes: click a red line and press `Ctrl+.` to add a missing `extern`, `import`, `global` or `start:`, to choose the file to link, or to save the file without BOM.
- A program without `bits 32` is now an error with a fix. Before, it was built and then crashed without a message.
- An unknown name such as `printf` now says which lines to add.
- Errors stay on their lines while you type, and go away when you add what was missing.

### 0.3.0 (2026-12-30)

- Programs made of several files: if a program uses something from another `.asm` file in the same folder, that file is built and linked too.
- If more than one file has it, choose with a comment such as `; link: double.asm`.
- The first run helps you download the tools, and you choose their folder instead of typing its path.
- New icon.

### 0.2.0 (2026-12-30)

#### New

- All errors and warnings are shown, on the right lines and in the right files. Before, only the first one was.
- Common errors now say what to do, for example when `global start` or an `import` is missing, or when the file is saved as UTF-8 with BOM.
- When linking fails, the message says why. Before, it only said "Command failed".
- While you debug, the program has a console window, so you can type input and see the output. To hide it, turn off `asm.showTerminalInDebugMode`.
- The output of NASM and ALINK is in the Output panel.

#### Changed

- `F5`, `F6` and `F7` now only work in `.asm` and `.nasm` files. Before, they replaced the normal keys in every file type.
- `F5` and `F6` also work while the cursor is in the terminal of the last run.
- Run now deletes the `.lst` and `.obj` files, as Debug already did. A failed build deletes them too. To keep them, turn off `asm.deleteLstFileAfterRun` and `asm.deleteObjFileAfterRun`.
- The tools folder is checked every time, and you are asked again if it was moved.
- The extension no longer writes to your settings when you switch tabs. You can delete `asm.showRunIconInEditorTitleMenu` and `asm.showStopIconInEditorTitleMenu` from them.
- Removed the setting `asm.showRunCommandInExplorerContextMenu`, which did nothing.

#### Fixed

- Programs now build in folders with letters such as `ș`, `ț` and `ă`.
- Files with more than one dot in the name, such as `lab.1.asm`, now build.
- `%include` now finds files next to the source file.
- Run now starts the program in the folder of its source file, as Debug does, so both find the same files.
- Run now works when the default terminal is Command Prompt or Git Bash.
- Run, Debug and Stop no longer close every OllyDbg and every program with the same name. They close only your program and the OllyDbg that has it open.

### 0.1.2

- Fixed the run command.

### 0.1.1

- Removed the comments from the assembly template.

### 0.1.0

- Save file before compiling.

### 0.0.9

- Assembly template added.

### 0.0.8

- Fixed error message not showing.

### 0.0.7

- Fixed path issue with nasm.

### 0.0.6

- Fixed error message not showing.

### 0.0.5

- Added usage instructions to the README.md file.

### 0.0.4

- Updated documentation

### 0.0.3

- Added logo and description to the extension.

### 0.0.2

- Fixed the issue with the extension not working on some systems.

### 0.0.1

- Initial Release
