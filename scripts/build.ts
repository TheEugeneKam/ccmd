import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dir, "..");
const entryPoint = path.join(rootDir, "src", "cli.ts");
const outDir = path.join(rootDir, "dist");
const outFile = path.join(outDir, "ccmd.mjs");
const cxOutFile = path.join(outDir, "cxmd.mjs");

const result = await Bun.build({
  entrypoints: [entryPoint],
  target: "node",
  format: "esm",
  minify: false,
});

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

const artifact = result.outputs[0];
if (!artifact) {
  console.error("Build failed: no output artifact generated.");
  process.exit(1);
}

let code = (await artifact.text()).replace(/\r\n/g, "\n").replace(/^\/\/ .+$/gm, (line) => line.replace(/\\/g, "/"));
if (code.startsWith("#!")) {
  const firstNewline = code.indexOf("\n");
  code = firstNewline === -1 ? "" : code.slice(firstNewline + 1);
}

if (/from\s*["']\.\.\/package\.json["']/.test(code)) {
  console.error("Build failed: package.json was not inlined into dist/ccmd.mjs.");
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, `#!/usr/bin/env node\n${code}`, "utf8");
chmodSync(outFile, 0o755);

writeFileSync(
  cxOutFile,
  '#!/usr/bin/env node\nglobalThis.__CCMD_DEFAULT_TARGET__ = "codex";\nawait import("./ccmd.mjs");\n',
  "utf8",
);
chmodSync(cxOutFile, 0o755);

console.log(
  `Built ${path.relative(rootDir, outFile)} and ${path.relative(rootDir, cxOutFile)}`,
);
