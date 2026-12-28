import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tailwind from "@tailwindcss/vite";

export default defineConfig({
  base: "./",
  resolve: {alias: {"@": fileURLToPath(new URL("./src", import.meta.url))}},
  plugins: [tailwind()],
  build: {
    // The in-process origin serves one pinned script; budget the entire
    // desktop frontend together. The embed step also checks compressed size.
    chunkSizeWarningLimit: 990,
    license: {fileName: "licenses.md"},
    target: ["chrome111", "safari16.4", "firefox128"],
    outDir: "../desktop/ext/wallpaper-native/.glass",
    emptyOutDir: true, cssCodeSplit: false, modulePreload: false,
    rolldownOptions: {
      // This is an entirely client-side document. Keep all other warnings.
      onwarn(warning, forward) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE" && warning.message.includes("use client")) return;
        forward(warning);
      },
      output: {entryFileNames:"surface.js", assetFileNames:"surface.[ext]", codeSplitting:false}
    },
  },
});
