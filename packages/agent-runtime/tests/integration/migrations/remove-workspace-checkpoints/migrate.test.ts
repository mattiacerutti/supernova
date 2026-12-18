import {existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, describe, expect, it, vi} from "vitest";
import {cleanupTempDirs} from "@tests/support/async";
import {oldFolder} from "@tests/support/old-layout";
import {createPiTestRuntime} from "@tests/support/test-runtime";

describe("removing workspace checkpoints", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    cleanupTempDirs(dirs);
  });

  function directory() {
    const path = mkdtempSync(join(tmpdir(), "sn-remove-checkpoints-"));
    dirs.push(path);
    return path;
  }

  async function start(root: string) {
    const pi = await createPiTestRuntime({root});
    await pi.unregister();
  }

  it("cleans a current-only root once without touching files outside snapshot storage", async () => {
    const root = directory();
    const snapshots = join(root, "checkpoints", "projects");
    mkdirSync(join(snapshots, "hash", "repositories"), {recursive: true});
    const sibling = join(root, "checkpoints", "unrelated");
    writeFileSync(sibling, "keep");
    await start(root);
    expect(existsSync(snapshots)).toBe(false);
    expect(readFileSync(sibling, "utf8")).toBe("keep");
    mkdirSync(snapshots);
    await start(root);
    expect(existsSync(snapshots)).toBe(true);
  });

  it("does not follow a redirected snapshot directory and retries cleanup even after the layout migration finished", async () => {
    const root = directory();
    const outside = directory();
    const legacy = join(oldFolder(root), "checkpoints");
    mkdirSync(join(legacy, "projects"), {recursive: true});
    mkdirSync(join(outside, "projects"));
    const marker = join(outside, "projects", "marker");
    writeFileSync(marker, "keep");
    const path = join(root, "checkpoints");
    symlinkSync(outside, path, "junction");
    const errors = vi.spyOn(console, "error");
    await start(root);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("will retry"), expect.any(Error));
    expect(readFileSync(marker, "utf8")).toBe("keep");
    unlinkSync(path);
    mkdirSync(join(path, "projects"), {recursive: true});
    await start(root);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(legacy)).toBe(false);
  });
});
