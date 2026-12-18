import {execFileSync} from "node:child_process";
import {copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {parseArgs} from "node:util";
import {compose} from "./compose.ts";

const {values, positionals} = parseArgs({
  allowPositionals: true,
  options: {before: {type: "string"}, after: {type: "string", default: "HEAD"}, layout: {type: "string"}},
});
const layout = values.layout ?? (values.before ? "split" : "single");
const layouts = values.before ? ["split", "sequential"] : ["single"];
if (positionals.length !== 1 || !layouts.includes(layout)) {
  throw new Error("Usage: node record.ts SCENARIO.ts [--after HEAD] [--before REF --layout split|sequential]");
}
const scenario = resolve(positionals[0]!);
const root = resolve(import.meta.dirname, "../../../..");
const commit = (ref: string) => execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], {cwd: root, encoding: "utf8"}).trim();
const after = commit(values.after);
const before = values.before && commit(values.before);
for (const program of ["ffmpeg", "ffprobe"]) execFileSync(program, ["-version"]);
const output = mkdtempSync(join(tmpdir(), "supernova-clip-"));
console.log(`Clip directory: ${output}`);

function record(side: string, revision: string) {
  const scratch = mkdtempSync(join(tmpdir(), "supernova-build-"));
  const cwd = join(scratch, "repo");
  const prefix = join(output, side);
  try {
    console.log(`Recording ${side}: ${revision}`);
    mkdirSync(cwd);
    const archive = join(scratch, "source.tar");
    execFileSync("git", ["archive", "--output", archive, revision], {cwd: root});
    execFileSync("tar", ["-xf", archive], {cwd});
    const env = {...process.env, HUSKY: "0"};
    execFileSync("bun", ["install", "--frozen-lockfile"], {cwd, env, stdio: "inherit"});
    execFileSync("bun", ["run", "build", "--filter=@supernova/server", "--filter=@supernova/web", "--output-logs=errors-only"], {cwd, env, stdio: "inherit"});

    // Both builds run the same driver and model. Only install test code after the production bundles are complete.
    const tests = "packages/web/tests/e2e";
    cpSync(join(root, tests, "harness"), join(cwd, tests, "harness"), {recursive: true});
    copyFileSync(scenario, join(cwd, tests, "specs/scenario.ts"));
    copyFileSync(join(import.meta.dirname, "capture.ts"), join(cwd, tests, "specs/clip.spec.ts"));
    execFileSync("bun", ["run", "test:e2e", "clip.spec.ts", "--reporter=line", "--output", `${prefix}-results`], {
      cwd,
      stdio: "inherit",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
        SUPERNOVA_E2E_SKIP_BUILD: "1",
        CLIP: prefix,
        LAYOUT: layout,
      },
    });
    return prefix;
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
}

const clips = before ? [record("before", before), record("after", after)] : [record("after", after)];
const preview = join(output, "preview");
mkdirSync(preview);
compose(clips, layout, preview);
const revisions = before ? `Before: \`${before}\` · After: \`${after}\`` : `Revision: \`${after}\``;
writeFileSync(join(preview, "report.md"), `${revisions}\n\n![Feature walkthrough](./clip.mp4)\n`);
console.log(`Review ${join(preview, "clip.mp4")}`);
