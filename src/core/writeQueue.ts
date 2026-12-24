// Writes to one file, strictly one after the other. Two overlapping writes can land in
// either order, and then the file holds the older text while the editor reports the newer
// one as saved (EDITOR_TEXT_EDITING_SPEC §6, "Ordinary writes").

export type WriteOutcome =
  | { status: 'written' }
  /** Never started: a newer write to the same file took its place. */
  | { status: 'superseded' }
  | { status: 'failed'; message: string };

interface Job {
  run: () => Promise<void>;
  done: (outcome: WriteOutcome) => void;
}

interface Lane {
  /** Runs after the open write. One is enough: only the newest text matters. */
  next: Job | null;
  /** Called when the lane is empty again. */
  waiting: Array<() => void>;
}

export class WriteQueue {
  private lanes = new Map<string, Lane>();

  /** Run `run` now, or once the open write to `target` has settled. Never rejects. */
  write(target: string, run: () => Promise<void>): Promise<WriteOutcome> {
    return new Promise((done) => {
      const lane = this.lanes.get(target);
      if (lane) {
        lane.next?.done({ status: 'superseded' });
        lane.next = { run, done };
        return;
      }
      const started: Lane = { next: null, waiting: [] };
      this.lanes.set(target, started);
      void this.work(target, started, { run, done });
    });
  }

  /** Is a write to `target` open or waiting? */
  isOpen(target: string): boolean {
    return this.lanes.has(target);
  }

  /** Resolves once no write to `target` is open or waiting. */
  idle(target: string): Promise<void> {
    const lane = this.lanes.get(target);
    return lane ? new Promise((resolve) => lane.waiting.push(resolve)) : Promise.resolve();
  }

  private async work(target: string, lane: Lane, first: Job): Promise<void> {
    let job: Job | null = first;
    while (job) {
      const { run, done }: Job = job;
      let outcome: WriteOutcome;
      try {
        await run();
        outcome = { status: 'written' };
      } catch (e) {
        outcome = { status: 'failed', message: e instanceof Error ? e.message : String(e) };
      }
      job = lane.next;
      lane.next = null;
      // Before anyone hears of it, so that they find the lane as it now is.
      if (!job) this.lanes.delete(target);
      done(outcome);
    }
    for (const resolve of lane.waiting) resolve();
  }
}
