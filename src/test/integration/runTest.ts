import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTests } from '@vscode/test-electron';

const root = resolve(__dirname, '../../..');
const tools = process.env.ASM_TOOLS;

/**
 * Starts a separate VS Code with its own settings and extensions, so the installed one stays
 * untouched. VSCODE_VERSION picks the version, for example 1.83.0.
 */
async function test(portable: boolean) {
  if (!tools) {
    throw new Error('Set ASM_TOOLS to the folder that contains the nasm and ollydbg folders.');
  }
  const profile = mkdtempSync(join(tmpdir(), 'asm-runner-test-'));
  const workspace = join(profile, 'lucrări asm');
  const settings = join(profile, 'data', 'User');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(settings, { recursive: true });
  writeFileSync(
    join(settings, 'settings.json'),
    JSON.stringify({
      'asm.executablePath': portable ? '' : tools,
      // Versions before 0.2.0 wrote these two on every change of tab.
      'asm.showRunIconInEditorTitleMenu': true,
      'asm.showStopIconInEditorTitleMenu': false,
      'editor.tabSize': 3,
    }),
  );
  try {
    await runTests({
      version: process.env.VSCODE_VERSION ?? 'stable',
      extensionDevelopmentPath: portable ? installInTools(join(profile, 'asm_tools'), tools) : root,
      extensionTestsPath: join(__dirname, 'index'),
      extensionTestsEnv: {
        ASM_TEST_SETTINGS: join(settings, 'settings.json'),
        ASM_TEST_PORTABLE: portable ? '1' : undefined,
      },
      launchArgs: [
        workspace,
        `--user-data-dir=${join(profile, 'data')}`,
        `--extensions-dir=${join(profile, 'extensions')}`,
        '--disable-extensions',
        '--disable-workspace-trust',
        '--disable-gpu',
        '--skip-welcome',
        '--skip-release-notes',
      ],
    });
  } finally {
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      // VS Code can hold a file a little longer. Windows cleans its temporary folder.
    }
  }
}

/** Copies the extension to where it is when a portable VS Code is inside the tools folder. */
function installInTools(folder: string, from: string): string {
  const extension = join(folder, 'vscode', 'app', 'data', 'extensions', 'asmollydbg');
  mkdirSync(extension, { recursive: true });
  cpSync(join(root, 'package.json'), join(extension, 'package.json'));
  for (const name of ['out', 'syntaxes']) {
    cpSync(join(root, name), join(extension, name), { recursive: true });
  }
  for (const name of ['nasm', 'ollydbg']) {
    symlinkSync(join(from, name), join(folder, name), 'junction');
  }
  return extension;
}

async function main() {
  await test(false);
  await test(true);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
