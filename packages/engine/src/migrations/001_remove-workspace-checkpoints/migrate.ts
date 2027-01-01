import {lstatSync, readdirSync, rmdirSync, rmSync} from "node:fs";
import {join} from "node:path";

/** Never follow a redirected legacy folder into a project or another installation. */
export function removeWorkspaceCheckpoints(root: string): void {
  const userdata = join(root, "userdata");
  const legacy = join(userdata, "agent");
  for (const dir of [userdata, legacy]) {
    if (lstatSync(dir, {throwIfNoEntry: false})?.isSymbolicLink()) throw new Error(`Cannot remove workspace snapshots through a symlink: ${dir}`);
  }
  for (const dir of [root, legacy]) {
    const path = join(dir, "checkpoints");
    const stat = lstatSync(path, {throwIfNoEntry: false});
    if (!stat) continue;
    if (!stat.isDirectory()) throw new Error(`Expected a workspace snapshot directory: ${path}`);
    // Manifests and private Git repositories both live under projects. Leave unrelated siblings alone.
    rmSync(join(path, "projects"), {recursive: true, force: true});
    if (readdirSync(path).length === 0) rmdirSync(path);
  }
}
