// NSH's stdin runner gives the whole scenario 30 seconds. Named tests also
// support a deadline for screenshot-heavy runs and real wallpaper downloads.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeTestDirectory } from './nsh-test-host.mjs';

const [scenario, target] = process.argv.slice(2);
// Both color schemes capture 22 frames before the final diagnostics and sidebar
// checks. Software rendering under Xvfb can take 90 seconds per scheme.
// Each interaction still has its own deadline.
const scenarios = new Map([['appearance', 360000], ['desktop', 180000], ['local-gallery', 240000]]);
if (!scenarios.has(scenario) || !['linux', 'windows'].includes(target)) {
  throw new Error('Usage: node scripts/run-nsh-native-check.mjs appearance|desktop|local-gallery linux|windows');
}
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = join(root, 'desktop', '.nsh');
mkdirSync(dir, { recursive: true });
const file = join(dir, `native-${scenario}-${process.pid}.test.tsx`);
const steps = readFileSync(new URL(`test-nsh-${scenario}.mjs`, import.meta.url), 'utf8');
const evidence = process.env.NSH_EVIDENCE_DIR || join(root, 'target', 'nsh-validation');
mkdirSync(evidence, { recursive: true });
const source = `import { open, test } from 'nsh/test';\n` +
  `test('native ${scenario}', async () => {\nconst app = await open('../App.tsx');\n` +
  `const platform = ${JSON.stringify(target)};\n` +
  `const capture = name => app.screenshot(${JSON.stringify(evidence.replaceAll('\\', '/') + '/')} + name);\n` +
  `${steps}\n}, ${scenarios.get(scenario)});\n`;
writeFileSync(file, source, { flag: 'wx' });
// Closing the window must exercise the confirmation, even on hosts with a tray.
// A caller supplying a fixture can also populate its local gallery.
const profile = scenario === 'local-gallery' || (scenario === 'appearance' && !process.env.BING_WALLPAPER_TEST_PROFILE)
  ? mkdtempSync(join(tmpdir(), 'nsh-' + scenario + '-')) : undefined;
try {
  if (profile && scenario === 'local-gallery') {
    const data = join(profile, 'BingWallpaperLib'), photos = join(data, 'Wallpapers');
    mkdirSync(photos, { recursive: true });
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ background_resident_enabled: false, language: 'en', auto_update_enabled: false, photo_motion: 'off' }));
    writeFileSync(join(data, 'favorites.json'), '["2026-10-12"]');
    for (let i = 0; i < 28; i++) copyFileSync(join(root, 'scripts/fixtures/appearance/snow.jpg'), join(photos, '0000-' + i + '.jpg'));
  } else if (profile) {
    const data = join(profile, 'BingWallpaperLib');
    const photos = join(data, 'Wallpapers');
    mkdirSync(photos, { recursive: true });
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ background_resident_enabled: false, language: 'english', show_fps: true }));
    // The native carousel commits a slide only after the new photo decodes.
    // Use real local photos for optical/interaction checks. The desktop scenario
    // separately exercises the live Bing download and system wallpaper APIs.
    const files = [
      ['snow.jpg', 'Winter landscape'],
      ['squirrel.jpg', 'Autumn canopy'],
    ].map(([name, title]) => {
      const path = join(root, 'scripts/fixtures/appearance', name);
      const url = 'data:image/jpeg;base64,' + readFileSync(path).toString('base64');
      return { name, title, path, url };
    });
    const snapshot = JSON.parse(readFileSync(join(root, 'assets/data/zxyongyo-bing-wallpaper.json'), 'utf8'));
    const last = Math.max(Date.now(), ...snapshot.images.map(photo => Date.parse(photo.date)));
    const catalog = Array.from({ length: 14 }, (_, i) => {
      const date = new Date(last + (14 - i) * 86400000).toISOString().slice(0, 10);
      const { name, title, path, url } = files[i % files.length];
      if (i < files.length) copyFileSync(path, join(photos, date + '_' + name));
      return { date, headline: title, title, url };
    });
    writeFileSync(join(data, 'wallpapers_cache.json'), JSON.stringify(catalog));
  }
  const args = ['test', file, '--target', target, process.env.NSH_TEST_HEADLESS === '1' ? '--headless' : '--foreground'];
  const env = profile ? { ...process.env, BING_WALLPAPER_TEST_PROFILE: profile } : process.env;
  const result = spawnSync(process.env.NSH_BIN || 'nsh', args, { stdio: 'inherit', env, cwd: nativeTestDirectory(root, target) });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  if (scenario === 'local-gallery' && result.status === 0) {
    const data = join(profile, 'BingWallpaperLib');
    if (readdirSync(join(data, 'Wallpapers')).some(name => /\.(jpg|png|webp)$/i.test(name))) {
      throw Error('Gallery deletion left an image on disk');
    }
    const log = join(data, 'diagnostics.log');
    if (existsSync(log) && /加载本地图片|读取本地图片|读取图片信息|setColorScheme|unknown variant|test connection closed/.test(readFileSync(log, 'utf8'))) {
      throw Error('Gallery or preference error in the isolated diagnostic log');
    }
    console.log('PASS · original download, card / preview / batch deletion, disk contents and diagnostics');
  }
} finally {
  rmSync(file);
  if (profile) rmSync(profile, { recursive: true, force: true });
}
