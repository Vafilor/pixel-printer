import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";

await mkdir("dist/vendor/three", { recursive: true });
const filamentFields = await readFile("src/pixel_printer/bambu_filament_fields.json", "utf8");
await Promise.all([
  copyFile("LICENSE", "dist/LICENSE"),
  copyFile("web/index.html", "dist/index.html"),
  copyFile("web/style.css", "dist/style.css"),
  copyFile("node_modules/fflate/esm/browser.js", "dist/vendor/fflate.js"),
  copyFile("node_modules/fflate/LICENSE", "dist/vendor/fflate-LICENSE"),
  copyFile("node_modules/three/build/three.module.js", "dist/vendor/three/three.module.js"),
  copyFile("node_modules/three/build/three.core.js", "dist/vendor/three/three.core.js"),
  copyFile("node_modules/three/examples/jsm/controls/OrbitControls.js", "dist/vendor/three/OrbitControls.js"),
  copyFile("node_modules/three/LICENSE", "dist/vendor/three/LICENSE"),
  cp("examples", "dist/examples", { recursive: true }),
  writeFile("dist/js/bambu-filament-fields.js", `export default ${filamentFields.trim()};\n`),
]);
