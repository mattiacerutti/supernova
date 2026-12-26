import {execFile} from "node:child_process";
import {createRequire} from "node:module";
import {chmod, copyFile, cp, mkdir, readdir, rm, writeFile} from "node:fs/promises";
import {arch, platform} from "node:os";
import {basename, dirname, join} from "node:path";
import {promisify} from "node:util";

const execFilePromise = promisify(execFile);
const fdVersion = "10.3.0";
const toolsDir = join(process.cwd(), "dist", "tools");
const distNodeModulesDir = join(process.cwd(), "dist", "node_modules");
const tmpDir = join(process.cwd(), "dist", ".tools-tmp");

interface ToolAsset {
  readonly binaryName: string;
  readonly fileName: string;
}

// TODO: The macOS x64 release is built on an arm64 runner, so this ships an arm64 `fd` in the x64 artifact and it fails.
function resolveFdAsset(): ToolAsset {
  const currentPlatform = platform();
  const currentArch = arch();
  const binaryName = currentPlatform === "win32" ? "fd.exe" : "fd";

  if (currentPlatform === "darwin") {
    const targetArch = currentArch === "arm64" ? "aarch64" : "x86_64";
    return {binaryName, fileName: `fd-v${fdVersion}-${targetArch}-apple-darwin.tar.gz`};
  }

  if (currentPlatform === "linux") {
    const targetArch = currentArch === "arm64" ? "aarch64" : "x86_64";
    return {binaryName, fileName: `fd-v${fdVersion}-${targetArch}-unknown-linux-gnu.tar.gz`};
  }

  if (currentPlatform === "win32") {
    const targetArch = currentArch === "arm64" ? "aarch64" : "x86_64";
    return {binaryName, fileName: `fd-v${fdVersion}-${targetArch}-pc-windows-msvc.zip`};
  }

  throw new Error(`Unsupported fd platform: ${currentPlatform}/${currentArch}`);
}

async function downloadFile(url: string, destination: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: ${response.status} ${response.statusText}`);
  }

  const bytes = await response.arrayBuffer();
  await writeFile(destination, Buffer.from(bytes));
}

async function extractArchive(archivePath: string): Promise<void> {
  if (archivePath.endsWith(".tar.gz")) {
    await execFilePromise("tar", ["xzf", archivePath, "-C", tmpDir]);
    return;
  }

  if (archivePath.endsWith(".zip")) {
    if (platform() === "win32") {
      const quotedArchivePath = `'${archivePath.replaceAll("'", "''")}'`;
      const quotedTmpDir = `'${tmpDir.replaceAll("'", "''")}'`;

      await execFilePromise("powershell.exe", [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        `Expand-Archive -LiteralPath ${quotedArchivePath} -DestinationPath ${quotedTmpDir} -Force`,
      ]);
      return;
    }

    await execFilePromise("unzip", ["-q", archivePath, "-d", tmpDir]);
    return;
  }

  throw new Error(`Unsupported archive format: ${archivePath}`);
}

async function findFile(rootDir: string, fileName: string): Promise<string | undefined> {
  const entries = await readdir(rootDir, {withFileTypes: true});

  for (const entry of entries) {
    const entryPath = join(rootDir, entry.name);
    if (entry.isFile() && entry.name === fileName) return entryPath;
    if (entry.isDirectory()) {
      const match = await findFile(entryPath, fileName);
      if (match) return match;
    }
  }

  return undefined;
}

async function prepareFd(): Promise<void> {
  const asset = resolveFdAsset();
  const archivePath = join(tmpDir, asset.fileName);
  const downloadUrl = `https://github.com/sharkdp/fd/releases/download/v${fdVersion}/${asset.fileName}`;

  await rm(tmpDir, {force: true, recursive: true});
  await mkdir(tmpDir, {recursive: true});
  await mkdir(toolsDir, {recursive: true});

  await downloadFile(downloadUrl, archivePath);
  await extractArchive(archivePath);

  const binaryPath = await findFile(tmpDir, asset.binaryName);
  if (!binaryPath) {
    throw new Error(`Could not find ${asset.binaryName} in ${basename(archivePath)}.`);
  }

  const outputPath = join(toolsDir, asset.binaryName);
  await rm(outputPath, {force: true});
  await copyFile(binaryPath, outputPath);

  if (platform() !== "win32") {
    await chmod(outputPath, 0o755);
  }

  await rm(tmpDir, {force: true, recursive: true});
}

/**
 * Every arch of the current platform is copied, since a release may build on a different arch than it targets
 * (releases install with `--os='*' --cpu='*'`); other platforms are skipped, Windows packages are ~12 MB each.
 */
async function preparePty(): Promise<void> {
  const require = createRequire(import.meta.url);
  const ptyPackage = dirname(require.resolve("@lydell/node-pty/package.json"));
  const platformPackages = Object.keys(require("@lydell/node-pty/package.json").optionalDependencies ?? {}).filter((name) => name.includes(`-${platform()}-`));
  const targetDir = join(distNodeModulesDir, "@lydell");
  await rm(targetDir, {force: true, recursive: true});
  await mkdir(targetDir, {recursive: true});
  await cp(ptyPackage, join(targetDir, basename(ptyPackage)), {dereference: true, recursive: true});
  for (const name of platformPackages) {
    let source: string;
    try {
      source = dirname(require.resolve(`${name}/package.json`));
    } catch {
      continue; // Not installed; a development install only has the current architecture's.
    }
    await cp(source, join(targetDir, basename(source)), {dereference: true, recursive: true});
  }
}

/** Photon loads a sibling WASM file, so ship the complete package rather than bundling its JavaScript. */
async function preparePhoton(): Promise<void> {
  const require = createRequire(import.meta.url);
  const source = dirname(require.resolve("@silvia-odwyer/photon/package.json"));
  const target = join(distNodeModulesDir, "@silvia-odwyer", "photon");
  await rm(target, {force: true, recursive: true});
  await mkdir(dirname(target), {recursive: true});
  await cp(source, target, {dereference: true, recursive: true});
}

/** Code mode resolves its worker relative to its own module and QuickJS loads its WASM from disk. */
async function prepareCodemode(): Promise<void> {
  const name = "@earendil-works/pi-codemode";
  const entry = Bun.resolveSync(name, import.meta.dir);
  const quickjs = createRequire(entry).resolve("quickjs-wasi/package.json");
  await cp(dirname(dirname(entry)), join(distNodeModulesDir, name), {dereference: true, recursive: true});
  await cp(dirname(quickjs), join(distNodeModulesDir, "quickjs-wasi"), {dereference: true, recursive: true});
}

await prepareCodemode();
await prepareFd();
await preparePty();
await preparePhoton();
