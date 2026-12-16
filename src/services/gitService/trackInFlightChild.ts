import type * as cp from 'child_process';
import type { GitService } from './index';

export function trackInFlightChild(this: GitService, child: cp.ChildProcess): void {
  this.inFlightChildren.add(child);
  child.once('close', () => {
    this.inFlightChildren.delete(child);
  });
}