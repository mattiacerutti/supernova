import {cpSync, mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {oldFolder} from "@tests/support/old-layout";

/**
 * Data roots written by released servers (`released-roots/README.md` says how). Never written again: a test that
 * writes its "old" data with the current libraries would not notice when the current release stops reading what users
 * have on disk.
 */
const FIXTURES = fileURLToPath(new URL("released-roots", import.meta.url));

/**
 * What each fixture holds: one session, its project at a path that does not exist, two turns (text with non-ASCII
 * characters), the second undone, and a title.
 */
export const releasedRoots = {
  /** 0.7.0's sessions folder: pi-durable 1.2.0 (SQLite schema 1), session state version 1. */
  "v0.7.0": {sessionId: "v070-session", title: "Old release session", projectPath: "/release/project", layout: "sessions"},
  /** 0.8.0's sessions folder: pi-durable 1.5.1 (SQLite schema 2, JSON-quoted kinds), session state version 2. */
  "v0.8.0": {sessionId: "v080-session", title: "Release session", projectPath: "/release/project", layout: "sessions"},
  /** A nightly's whole root after the move to stores: Chord 1.5.1 stores, pi-durable 1.5.1 tables and documents. */
  nightly: {sessionId: "nightly-session", title: "Nightly session", projectPath: "/nightly/project", layout: "root"},
} as const;

export type ReleasedRoot = keyof typeof releasedRoots;

/** A fresh data root holding a copy of `release`'s files where that release kept them; the fixture stays untouched. */
export function copyReleasedRoot(release: ReleasedRoot): string {
  const root = mkdtempSync(join(tmpdir(), `supernova-${release}-`));
  const from = join(FIXTURES, release);
  cpSync(from, releasedRoots[release].layout === "root" ? root : join(oldFolder(root), "sessions"), {recursive: true});
  return root;
}
