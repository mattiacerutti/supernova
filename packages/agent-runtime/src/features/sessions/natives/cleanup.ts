import {randomUUID} from "node:crypto";
import {setImmediate} from "node:timers/promises";
import type {CleanupChange, CleanupPolicy, CleanupPreview, CleanupState, ConfirmCleanup} from "@supernova/contracts/services/sessions/procedures";
import type {SessionRecord} from "@supernova/agent-runtime/features/sessions/contract";
import {cleanupAction} from "@supernova/agent-runtime/features/sessions/lib/retention/policy";
import type {OperationDeps} from "@supernova/agent-runtime/features/sessions/operations/deps";
import {archiveSession} from "@supernova/agent-runtime/features/sessions/operations/archive-session";
import {deleteSession} from "@supernova/agent-runtime/features/sessions/operations/delete-session";

interface CleanupDeps extends OperationDeps {
  readonly current: () => CleanupState;
  readonly save: (state: CleanupState) => Promise<void>;
}

interface Candidate {
  readonly record: SessionRecord;
  readonly action: "archive" | "delete";
  readonly removeWorktree: boolean;
}

interface Proposal {
  readonly change: CleanupChange;
  readonly preview: CleanupPreview;
  readonly candidates: readonly Candidate[];
  readonly expires: number;
}

export class Cleanup {
  private readonly deps: CleanupDeps;
  private proposal: Proposal | undefined;
  private running = false;

  public constructor(deps: CleanupDeps) {
    this.deps = deps;
  }

  private candidates(policy: CleanupPolicy): Candidate[] {
    const sessions = this.deps.sessions();
    const now = Date.now();
    const candidates: Candidate[] = [];
    if (!policy.autoArchiveAfterDays && !policy.autoDeleteAfterDays) return candidates;
    for (const record of sessions.all()) {
      const action = cleanupAction(record, policy, now);
      if (!action || sessions.isChanging(record.id) || this.deps.status().busy(record.id)) continue;
      const removeWorktree = action === "delete" && policy.autoDeleteWorktrees && !!record.worktreeIdentity && !sessions.sharedWorktree(record);
      candidates.push({record, action, removeWorktree});
    }
    return candidates;
  }

  public preview(change: CleanupChange): CleanupPreview {
    const {policy, revision} = change;
    const current = this.deps.current();
    if (this.running || revision !== current.revision) throw new Error("Cleanup settings changed or cleanup is running. Try again.");
    const before = current.policy;
    const deletionChanged =
      policy.autoDeleteAfterDays !== before.autoDeleteAfterDays || policy.autoDeleteFrom !== before.autoDeleteFrom || policy.autoDeleteWorktrees !== before.autoDeleteWorktrees;
    const onlyDisablingWorktrees =
      before.autoDeleteWorktrees && !policy.autoDeleteWorktrees && before.autoDeleteAfterDays === policy.autoDeleteAfterDays && before.autoDeleteFrom === policy.autoDeleteFrom;
    const destructive = deletionChanged && !onlyDisablingWorktrees && policy.autoDeleteAfterDays !== null;
    const disabling = !destructive && (policy.autoArchiveAfterDays === null || policy.autoArchiveAfterDays === before.autoArchiveAfterDays);
    // Changing only archival must never trigger deletion without its separate confirmation.
    const candidates = disabling ? [] : this.candidates(policy).filter(({action}) => action === (destructive ? "delete" : "archive"));
    const ids = new Set(candidates.map(({record}) => record.id));
    const preview = {
      token: randomUUID(),
      disabling,
      destructive,
      deletions: destructive ? candidates.length : 0,
      archives: destructive ? 0 : candidates.length,
      worktrees: candidates.filter((candidate) => candidate.removeWorktree).length,
      terminals: this.deps
        .terminals()
        .list()
        .filter((terminal) => ids.has(terminal.sessionId) && terminal.exitCode === undefined).length,
    };
    this.proposal = {change, preview, candidates, expires: Date.now() + 300_000};
    return preview;
  }

  public async confirm({token}: ConfirmCleanup): Promise<void> {
    const proposal = this.proposal;
    if (this.running || !proposal || proposal.preview.token !== token || proposal.expires < Date.now() || proposal.change.revision !== this.deps.current().revision)
      throw new Error("The preview expired or changed. Review cleanup again.");
    this.proposal = undefined;
    this.running = true;
    try {
      const {revision, policy} = proposal.change;
      await this.deps.save({revision: revision + 1, policy, report: ""});
      await this.run(proposal.candidates);
    } finally {
      this.running = false;
    }
  }

  public async maintain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const record of this.deps.sessions().all()) {
        if (record.disposition !== "deleting") continue;
        try {
          await deleteSession({sessionId: record.id, archived: true, removeWorktree: false}, this.deps);
        } catch (error) {
          console.error("[cleanup] Could not finish deleting chat", record.id, error);
        }
      }
      await this.run(this.candidates(this.deps.current().policy));
    } finally {
      this.running = false;
    }
  }

  private async run(candidates: readonly Candidate[]): Promise<void> {
    if (!candidates.length) return;
    let failed = 0;
    let retained = 0;
    let processed = 0;
    for (const {record, action, removeWorktree} of candidates) {
      if (++processed % 20 === 0) await setImmediate();
      const {id: sessionId, updatedAt, archivedAt, projectPath} = record;
      const current = this.deps.sessions().find(sessionId);
      if (
        !current ||
        current.archivedAt !== archivedAt ||
        current.updatedAt !== updatedAt ||
        current.createdAt !== record.createdAt ||
        this.deps.status().busy(sessionId) ||
        cleanupAction(current, this.deps.current().policy, Date.now()) !== action
      )
        continue;
      try {
        if (action === "archive") await archiveSession({sessionId, projectPath}, this.deps, updatedAt);
        else {
          const result = await deleteSession({sessionId, archived: !!archivedAt, removeWorktree}, this.deps, updatedAt);
          if (result.warning || (record.worktree && !removeWorktree && this.deps.current().policy.autoDeleteWorktrees)) retained++;
        }
      } catch (error) {
        failed++;
        console.error("[cleanup]", sessionId, error);
      }
    }
    const report = [failed ? `Chats that couldn't be cleaned up: ${failed}.` : "", retained ? `Worktrees or branches kept: ${retained}.` : ""].filter(Boolean).join(" ");
    if (report !== this.deps.current().report) await this.deps.save({...this.deps.current(), report});
  }
}
