export interface CheckpointStore {
  readonly capture: (input: {readonly checkpointId: string; readonly projectRoot: string; readonly sessionId: string}) => Promise<void>;
  readonly deleteSession: (input: {readonly projectRoot: string; readonly sessionId: string}) => Promise<void>;
  readonly restore: (input: {
    readonly checkpointId: string;
    readonly force: boolean;
    // When absent, force is required and the live workspace is captured as the restore baseline.
    readonly fromCheckpointId: string | undefined;
    readonly projectRoot: string;
    readonly sessionId: string;
  }) => Promise<void>;
}
