// Render the production clear lens over a supplied photograph for comparison
// with the upstream Glisse component at the same logical size and position.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeTestDirectory } from "./nsh-test-host.mjs";

const [platform, photo, destination] = process.argv.slice(2);
if (!["windows", "linux", "macos"].includes(platform) || !photo || !destination) {
  throw Error("Usage: node scripts/capture-nsh-glass.mjs windows|linux|macos image.jpg output-directory");
}
const root = fileURLToPath(new URL("../", import.meta.url));
const working = nativeTestDirectory(root, platform);
mkdirSync(join(root, "desktop/.nsh"), { recursive: true });
const fixture = mkdtempSync(join(root, "desktop/.nsh/glisse-"));
const output = relative(working, resolve(destination)).replaceAll("\\", "/");
mkdirSync(resolve(destination), { recursive: true });
const image = "data:image/jpeg;base64," + readFileSync(photo).toString("base64");
try {
  writeFileSync(join(fixture, "Scene.tsx"), `
    import { Image, mount, View } from "nsh";
    import { Button } from "nsh/base";
    import { GlassFace, glassPress } from "../../src/ui/Glass";
    mount(() => { const press = glassPress(); press.size(176, 72);
    return <View class="flex-1">
      <Image src={${JSON.stringify(image)}} class="absolute inset-0" style={{width:640,height:360,objectFit:"cover"}} />
      <Button testID="lens" class="absolute" style={{left:208,top:104,width:176,height:72,...press.style}}
        onMouseMove={e => press.move(e.pagePosition)} onPressDown={press.down} onPressUp={press.up}
        onPress={() => { press.down(); setTimeout(press.up, 1000); }}>
        <GlassFace finish="clear" radius={36} pressed={press.held()} />
      </Button>
      <View class="absolute size-1" testID={press.held() ? "held" : "idle"} />
    </View>; });`);
  const test = join(fixture, "capture.test.tsx");
  writeFileSync(test, `
    import { open, test } from "nsh/test";
    test("renders Glisse over the reference photo", async () => {
      const app = await open("./Scene.tsx", { reducedMotion: false });
      await app.setViewport(640, 360);
      await app.waitFor("lens");
      for (const scheme of ["light","dark"]) {
        await app.setColorScheme(scheme);
        await new Promise(resolve => setTimeout(resolve, 800));
        const save = name => app.screenshot(${JSON.stringify(output)} + "/" + scheme + "-" + name + ".png");
        await save("native");
        await app.hover("lens");
        await new Promise(resolve => setTimeout(resolve, 180));
        await save("hover");
        // The native Windows test agent exposes a complete click. The fixture
        // holds the production spring target for one second after that click.
        await app.press("lens");
        await app.waitFor("held");
        await new Promise(resolve => setTimeout(resolve, 180));
        await save("press");
        await app.waitFor("idle");
      }
    }, 60000);`);
  const args = ["test", test, "--target", platform];
  if (platform === "windows") args.push("--foreground");
  const child = spawnSync(process.env.NSH_BIN || "nsh", args, { cwd: working, stdio: "inherit" });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
