import {readFile} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import {isDeepStrictEqual} from "node:util";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import type {FileWatcher} from "@earendil-works/pi-durable/env";
import {NodeExecutionEnv} from "@earendil-works/pi-durable/env/node";
import {type ContextFile, loadContextFiles} from "@supernova/engine/features/workspace/lib/prompt/instructions";
import {loadSkills, type Skill} from "@supernova/engine/features/workspace/lib/prompt/skills";
import {resolveProjectPath} from "@supernova/engine/lib/project-path";

interface Snapshot {
  readonly contextFiles: readonly ContextFile[];
  readonly skills: readonly Skill[];
}

export interface Prompt {
  readonly cwd: string;
  current(): Snapshot;
  readSkill(name: string): Promise<{filePath: string; content: string} | undefined>;
}

interface PromptHandle extends Prompt {
  close(): Promise<void>;
}

interface Subscriber {
  readonly skills?: (skills: readonly Skill[]) => void;
  readonly warn?: (message: string) => void;
}

export class PromptFiles {
  private readonly directories = new Map<string, DirectoryPrompt>();
  private readonly home: () => string;

  public constructor(home: () => string) {
    this.home = home;
  }

  public watch(path: string, subscriber: Subscriber = {}): Promise<PromptHandle> {
    const cwd = resolveProjectPath(path);
    let directory = this.directories.get(cwd);
    if (!directory) {
      directory = new DirectoryPrompt(cwd, this.home());
      this.directories.set(cwd, directory);
    }
    return directory.hold(subscriber, () => this.directories.delete(cwd));
  }
}

const EMPTY: Snapshot = {contextFiles: [], skills: []};

class DirectoryPrompt {
  private readonly input: {cwd: string; home: string};
  private readonly env: NodeExecutionEnv;
  private readonly subscribers = new Set<Subscriber>();
  private snapshot?: Snapshot;
  private watcher?: FileWatcher;
  private paths = new Set<string>();
  private retry?: NodeJS.Timeout;
  private readonly ready: Promise<void>;
  private pending: Promise<void>;
  private queued = false;
  private lastFailure?: string;

  public constructor(cwd: string, home: string) {
    this.input = {cwd, home};
    this.env = new NodeExecutionEnv({cwd});
    this.ready = this.refresh();
    this.pending = this.ready;
  }

  public async hold(subscriber: Subscriber, onLastClose: () => void): Promise<PromptHandle> {
    const holder = {...subscriber};
    this.subscribers.add(holder);
    await this.ready;
    if (!this.snapshot) holder.warn?.("Could not load instructions and skills. Continuing without them for now.");
    holder.skills?.(this.snapshot?.skills ?? []);
    return {
      cwd: this.input.cwd,
      current: () => this.snapshot ?? EMPTY,
      readSkill: (name) => this.readSkill(name, holder),
      close: async () => {
        if (!this.subscribers.delete(holder) || this.subscribers.size) return;
        onLastClose();
        await this.pending;
        clearTimeout(this.retry);
        await this.watcher?.stop(context);
      },
    };
  }

  private async readSkill(name: string, holder: Subscriber) {
    if (!this.snapshot) return undefined;
    // Resolve only by a discovered name. The client cannot supply a path to read.
    const skill = this.snapshot.skills.find((item) => item.name === name);
    if (skill) {
      try {
        return {filePath: skill.filePath, content: await readFile(skill.filePath, "utf8")};
      } catch (error) {
        console.warn(`[skills] ${skill.filePath}: ${error}`);
      }
    }
    if (this.subscribers.has(holder)) holder.warn?.(`Could not read skill ${name}. Continuing without it.`);
    return undefined;
  }

  private changed(): void {
    if (this.queued || !this.subscribers.size) return;
    this.queued = true;
    this.pending = this.pending.then(async () => {
      this.queued = false;
      if (!this.subscribers.size) return;
      clearTimeout(this.retry);
      const previous = this.snapshot?.skills;
      await this.refresh();
      if (!this.snapshot || isDeepStrictEqual(previous, this.snapshot.skills)) return;
      for (const subscriber of this.subscribers) subscriber.skills?.(this.snapshot.skills);
    });
  }

  private async refresh(): Promise<void> {
    let retried = false;
    for (;;) {
      const paths = new Set<string>();
      try {
        const contextFiles = loadContextFiles(this.input, paths);
        const {skills, diagnostics} = loadSkills(this.input, paths);
        if (!this.watcher || !isDeepStrictEqual(paths, this.paths)) {
          const installed = await this.watch(paths);
          // A write between discovery and installing the watches needn't generate an event.
          if (installed) continue;
        }
        for (const diagnostic of diagnostics) console.warn(`[skills] ${diagnostic.path}: ${diagnostic.message}`);
        this.lastFailure = undefined;
        this.snapshot = {contextFiles, skills};
        if (!this.watcher) this.poll();
        return;
      } catch (error) {
        // Editors can briefly leave a file unreadable during replacement. Never publish half a load.
        if (!retried) {
          retried = true;
          await delay(200);
          continue;
        }
        if (!this.watcher && paths.size) await this.watch(paths);
        const failure = String(error);
        if (failure !== this.lastFailure) console.warn(`[prompt] ${this.input.cwd}: ${failure}`);
        this.lastFailure = failure;
        this.poll();
        return;
      }
    }
  }

  private poll(): void {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.changed(), 2000);
  }

  private async watch(paths: Set<string>): Promise<boolean> {
    await this.watcher?.stop(context);
    const result = await this.env.watch(
      [...paths].map((path) => ({path, exclude: {names: ["node_modules"]}})),
      (change) => {
        if (change.kind === "failed") this.watcher = undefined;
        this.changed();
      },
      context
    );
    this.paths = paths;
    this.watcher = result.ok ? result.value : undefined;
    return result.ok;
  }
}
