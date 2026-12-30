import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTests } from '@vscode/test-electron';

/**
 * Starts a separate VS Code with its own settings and extensions, so the installed one stays
 * untouched. VSCODE_VERSION picks the version, for example 1.83.0.
 */
async function main() {
  const root = resolve(__dirname, '../../..');
  const profile = mkdtempSync(join(tmpdir(), 'asm-runner-test-'));
  const workspace = join(profile, 'lucrări asm');
  const settings = join(profile, 'data', 'User');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(settings, { recursive: true });
  writeFileSync(
    join(settings, 'settings.json'),
    JSON.stringify({
      'asm.executablePath': process.env.ASM_TOOLS,
      // Versions before 0.2.0 wrote these two on every change of tab.
      'asm.showRunIconInEditorTitleMenu': true,
      'asm.showStopIconInEditorTitleMenu': false,
      'editor.tabSize': 3,
    }),
  );
  try {
    await runTests({
      version: process.env.VSCODE_VERSION ?? 'stable',
      extensionDevelopmentPath: root,
      extensionTestsPath: join(__dirname, 'index'),
      extensionTestsEnv: { ASM_TEST_SETTINGS: join(settings, 'settings.json') },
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

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
