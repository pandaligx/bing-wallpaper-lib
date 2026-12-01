// NSH's stdin runner gives the whole scenario 30 seconds. Named tests also
// support a deadline for screenshot-heavy runs and real wallpaper downloads.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
try {
  const args = ['test', file, '--target', target];
  if (target === 'windows') args.push('--foreground');
  const result = spawnSync(process.env.NSH_BIN || 'nsh', args, { stdio: 'inherit', cwd: nativeTestDirectory(root, target) });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(file);
}
