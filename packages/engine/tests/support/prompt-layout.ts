import {mkdirSync, mkdtempSync, realpathSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";

/** `home/` and `home/code/repo/app`, a project inside a Git repository, with `files` written relative to `home/`. */
export function promptLayout(tempDirs: string[], files: Readonly<Record<string, string>>) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "supernova-discovery-")));
  tempDirs.push(home);
  const repo = join(home, "code", "repo");
  mkdirSync(join(repo, ".git"), {recursive: true});
  writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
  const project = join(repo, "app");
  mkdirSync(project, {recursive: true});
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), {recursive: true});
    writeFileSync(join(home, path), content);
  }
  return {home, repo, project};
}
