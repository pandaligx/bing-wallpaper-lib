// NSH's stdin runner gives the whole scenario 30 seconds. Named tests also
// support a deadline for screenshot-heavy runs and real wallpaper downloads.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeTestDirectory } from './nsh-test-host.mjs';

const [scenario, target] = process.argv.slice(2);
const scenarios = new Map([['appearance', 180000], ['desktop', 180000]]);
if (!scenarios.has(scenario) || !['linux', 'windows'].includes(target)) {
  throw new Error('Usage: node scripts/run-nsh-native-check.mjs appearance|desktop linux|windows');
}
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = join(root, 'desktop', '.nsh');
mkdirSync(dir, { recursive: true });
const file = join(dir, `native-${scenario}-${process.pid}.test.tsx`);
const steps = readFileSync(new URL(`test-nsh-${scenario}.mjs`, import.meta.url), 'utf8');
const evidence = join(root, 'target', 'nsh-validation');
mkdirSync(evidence, { recursive: true });
const source = `import { open, test } from 'nsh/test';\n` +
  `test('native ${scenario}', async () => {\nconst app = await open('../App.tsx');\n` +
  `const capture = name => app.screenshot(${JSON.stringify(evidence.replaceAll('\\', '/') + '/')} + name);\n` +
  `${steps}\n}, ${scenarios.get(scenario)});\n`;
writeFileSync(file, source, { flag: 'wx' });
// Closing the window must exercise the confirmation, even on hosts with a tray.
// A caller supplying a fixture can also populate its local gallery.
const profile = scenario === 'appearance' && !process.env.BING_WALLPAPER_TEST_PROFILE
  ? mkdtempSync(join(tmpdir(), 'nsh-appearance-')) : undefined;
try {
  if (profile) {
    const data = join(profile, 'BingWallpaperLib');
    mkdirSync(data);
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ background_resident_enabled: false }));
  }
  const args = ['test', file, '--target', target];
  if (target === 'windows') args.push('--foreground');
  const env = profile ? { ...process.env, BING_WALLPAPER_TEST_PROFILE: profile } : process.env;
  const result = spawnSync(process.env.NSH_BIN || 'nsh', args, { stdio: 'inherit', env, cwd: nativeTestDirectory(root, target) });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(file);
  if (profile) rmSync(profile, { recursive: true, force: true });
}
