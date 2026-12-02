// Builds dist/ for Node (Bun imports src/ directly):
//   dist/esm  ESM bundle + .d.ts             (import)
//   dist/cjs  CommonJS bundle + .d.ts copies (require), under a {"type":"commonjs"} package.json
//             so TypeScript's NodeNext resolution reads those declarations as CommonJS.
import { $ } from "bun";
import { cp, mkdir, rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });

for (const format of ["esm", "cjs"] as const) {
  const result = await Bun.build({
    entrypoints: ["src/index.ts"],
    outdir: `dist/${format}`,
    target: "node",
    format,
    packages: "external",
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}

await $`tsc -p tsconfig.build.json --outDir dist/esm`;
await cp("dist/esm", "dist/cjs", { recursive: true, filter: (src) => !src.endsWith(".js") });
await mkdir("dist/cjs", { recursive: true });
await Bun.write("dist/cjs/package.json", JSON.stringify({ type: "commonjs" }, null, 2) + "\n");

console.log("built dist/esm and dist/cjs");
