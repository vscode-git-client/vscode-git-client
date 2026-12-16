import * as assert from 'assert';
import { describe, it } from 'node:test';
import * as vscode from 'vscode';
import { GitCommand } from '../config/commands';
import { GraphTreeProvider, LoadMoreTreeItem } from '../providers/graphTreeProvider';
import { StateStore } from '../state/stateStore';
import { CommitFilters, GraphCommit } from '../types';
import { GraphFilterSession } from '../views/graphFilterSession';

function makeCommit(sha: string): GraphCommit {
  return {
    graph: '-',
    sha,
    shortSha: sha.slice(0, 7),
    parents: [],
    refs: [],
    author: 'A',
    date: '2024-01-01T00:00:00Z',
    subject: 'msg'
  };
}

function makeFullPage(size = 200): GraphCommit[] {
  return Array.from({ length: size }, (_, i) => makeCommit(`a${String(i).padStart(39, '0')}`));
}

function makeStubGit(
  getGraph: (maxCount: number, skip: number, filters?: CommitFilters) => Promise<GraphCommit[]>
): unknown {
  return {
    isRepo: async () => true,
    getLocalBranches: async () => [],
    getRemoteBranches: async () => [],
    getRemoteFetchUrls: async () => new Map<string, string>(),
    getTagsBasic: async () => [],
    getTagAvailabilityByRemote: async () => new Map<string, Set<string>>(),
    mergeTagAvailability: (tags: readonly unknown[]) => tags,
    getStashes: async () => [],
    getChangedFiles: async () => [],
    getOperationState: async () => ({ kind: 'none' as const }),
    getMergeConflicts: async () => [],
    getWorktrees: async () => [],
    getSubmodules: async () => [],
    getGraph,
    rootPath: '/workspace',
    samePath: (left: string, right: string) => left === right,
    cancelInFlightCommands: () => {}
  };
}

function makeWorkspaceState(): vscode.Memento {
  const data = new Map<string, unknown>();
  return {
    keys: () => Array.from(data.keys()) as readonly string[],
    get: <T>(key: string, defaultValue?: T): T | undefined =>
      data.has(key) ? (data.get(key) as T) : defaultValue,
    update: async (key: string, value: unknown) => {
      data.set(key, value);
    }
  } as vscode.Memento;
}

async function waitFor(condition: () => boolean, timeoutMs = 1000): Promise<void> {
  const startedAt = Date.now();
  while (!condition()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const stubLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  dispose: () => {}
};

function makeStateStub(graph: GraphCommit[], graphHasMore: boolean): unknown {
  return {
    graph,
    graphHasMore,
    onDidChange: () => ({ dispose: () => {} })
  };
}

describe('StateStore graph pagination', () => {
  it('loadMoreGraph uses skip=0 on first call and appends results', async () => {
    const calls: Array<{ maxCount: number; skip: number }> = [];
    const page = makeFullPage(200);
    const stubGit = makeStubGit(async (maxCount, skip) => {
      calls.push({ maxCount, skip });
      return page;
    });
    const state = new StateStore(
      stubGit as never,
      stubLogger as never,
      { get: () => undefined } as never,
      makeWorkspaceState()
    );

    await state.loadMoreGraph();

    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0], { maxCount: 200, skip: 0 });
    assert.strictEqual(state.graph.length, 200);
    assert.strictEqual(state.graphHasMore, true);
  });

  it('loadMoreGraph uses skip=prevLength on second call', async () => {
    const calls: Array<{ maxCount: number; skip: number }> = [];
    let callCount = 0;
    const stubGit = makeStubGit(async (maxCount, skip) => {
      calls.push({ maxCount, skip });
      callCount++;
      return callCount === 1 ? makeFullPage(200) : makeFullPage(50);
    });
    const state = new StateStore(
      stubGit as never,
      stubLogger as never,
      { get: () => undefined } as never,
      makeWorkspaceState()
    );

    await state.loadMoreGraph();
    await state.loadMoreGraph();

    assert.deepStrictEqual(calls[1], { maxCount: 200, skip: 200 });
    assert.strictEqual(state.graph.length, 250);
    assert.strictEqual(state.graphHasMore, false);
  });

  it('loadMoreGraph sets graphHasMore=false on partial page', async () => {
    const stubGit = makeStubGit(async () => makeFullPage(42));
    const state = new StateStore(
      stubGit as never,
      stubLogger as never,
      { get: () => undefined } as never,
      makeWorkspaceState()
    );

    await state.loadMoreGraph();

    assert.strictEqual(state.graphHasMore, false);
  });

  it('graphHasMore starts false before any load', () => {
    const stubGit = makeStubGit(async () => []);
    const state = new StateStore(
      stubGit as never,
      stubLogger as never,
      { get: () => undefined } as never,
      makeWorkspaceState()
    );
    assert.strictEqual(state.graphHasMore, false);
  });

  it('refreshGraph resets graphHasMore to false', async () => {
    let callCount = 0;
    const stubGit = makeStubGit(async () => {
      callCount++;
      // First call (loadMoreGraph): full page → hasMore=true
      // Second call (loadGraph via refreshGraph): partial page → hasMore=false
      return callCount === 1 ? makeFullPage(200) : makeFullPage(10);
    });
    const state = new StateStore(
      stubGit as never,
      stubLogger as never,
      { get: () => undefined } as never,
      makeWorkspaceState()
    );

    await state.loadMoreGraph();
    assert.strictEqual(state.graphHasMore, true, 'should be true after full page');

    await state.refreshGraph({});
    assert.strictEqual(state.graphHasMore, false, 'should be false after partial-page reload');
    assert.strictEqual(state.graph.length, 10, 'graph should be replaced not appended');
  });

  it('switchRepository resolves after a small graph page and skips hidden graph reloads', async () => {
    const calls: Array<{ maxCount: number; skip: number }> = [];
    let localBranchLoads = 0;
    const stubGit = {
      ...(makeStubGit(async (maxCount, skip) => {
        calls.push({ maxCount, skip });
        return makeFullPage(maxCount);
      }) as Record<string, unknown>),
      getLocalBranches: async () => {
        localBranchLoads++;
        return [];
      },
      selectRepository: () => true
    };
    const state = new StateStore(
      stubGit as never,
      stubLogger as never,
      { get: () => undefined } as never,
      makeWorkspaceState()
    );

    await state.switchRepository(vscode.Uri.file('/workspace/submodule'));

    assert.deepStrictEqual(calls, [{ maxCount: 100, skip: 0 }]);
    assert.strictEqual(state.graph.length, 100);
    assert.strictEqual(state.graphHasMore, true, 'pagination continues from the small page');

    await waitFor(() => localBranchLoads > 0);
    assert.strictEqual(localBranchLoads, 1, 'refs load in the background refresh');
    assert.deepStrictEqual(calls, [{ maxCount: 100, skip: 0 }], 'hidden graph is not reloaded');
  });

  it('switchRepository reloads a visible graph at the normal page size in background', async () => {
    const calls: Array<{ maxCount: number; skip: number }> = [];
    const stubGit = {
      ...(makeStubGit(async (maxCount, skip) => {
        calls.push({ maxCount, skip });
        return makeFullPage(maxCount);
      }) as Record<string, unknown>),
      selectRepository: () => true
    };
    const state = new StateStore(
      stubGit as never,
      stubLogger as never,
      { get: () => undefined } as never,
      makeWorkspaceState()
    );
    state.setRefreshScopeVisible('graph', true);
    await waitFor(() => calls.length > 0);
    calls.length = 0;

    await state.switchRepository(vscode.Uri.file('/workspace/submodule'));
    assert.deepStrictEqual(calls[0], { maxCount: 100, skip: 0 });

    await waitFor(() => calls.length >= 2);
    assert.deepStrictEqual(calls[1], { maxCount: 200, skip: 0 });
  });

  it('switchRepository cancels pending scheduled refreshes for the previous repo', async () => {
    let refsLoads = 0;
    const stubGit: Record<string, unknown> = {
      ...(makeStubGit(async (maxCount) => makeFullPage(maxCount)) as Record<string, unknown>),
      getLocalBranches: async () => {
        refsLoads += 1;
        return [];
      },
      selectRepository: (uri: vscode.Uri) => {
        stubGit.rootPath = uri.fsPath;
        return true;
      }
    };
    const state = new StateStore(
      stubGit as never,
      stubLogger as never,
      { get: () => undefined } as never,
      makeWorkspaceState()
    );

    void state.requestRefresh(['refs'], { delayMs: 100 });
    await state.switchRepository(vscode.Uri.file('/workspace/submodule'));
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.strictEqual(
      refsLoads,
      1,
      'pre-switch pending refs refresh should be cancelled; only post-switch background refs load runs'
    );
  });

  it('switchRepository logs background refresh failures instead of rejecting', async () => {
    let isRepoCalls = 0;
    const warnings: string[] = [];
    const stubGit = {
      ...(makeStubGit(async (maxCount) => makeFullPage(maxCount)) as Record<string, unknown>),
      isRepo: async () => {
        isRepoCalls++;
        if (isRepoCalls > 1) {
          throw new Error('git unavailable');
        }
        return true;
      },
      selectRepository: () => true
    };
    const logger = { ...stubLogger, warn: (message: string) => warnings.push(message) };
    const state = new StateStore(
      stubGit as never,
      logger as never,
      { get: () => undefined } as never,
      makeWorkspaceState()
    );

    assert.strictEqual(await state.switchRepository(vscode.Uri.file('/workspace/submodule')), true);

    await waitFor(() => warnings.length > 0);
    assert.match(warnings[0], /Background refresh after repository switch failed: .*git unavailable/);
  });
});

describe('GraphTreeProvider pagination', () => {
  it('getChildren includes LoadMoreTreeItem when graphHasMore is true', async () => {
    const commits = [makeCommit('abc123' + '0'.repeat(34))];
    const state = makeStateStub(commits, true);
    const provider = new GraphTreeProvider(state as never, {} as never);
    const children = await provider.getChildren();
    assert.strictEqual(children.length, 2);
    const last = children[children.length - 1];
    assert.ok(last instanceof LoadMoreTreeItem, 'last item should be LoadMoreTreeItem');
    assert.strictEqual(last.contextValue, 'graphLoadMore');
    assert.strictEqual(last.command?.command, GitCommand.GraphLoadMore);
  });

  it('getChildren omits LoadMoreTreeItem when graphHasMore is false', async () => {
    const commits = [makeCommit('abc123' + '0'.repeat(34))];
    const state = makeStateStub(commits, false);
    const provider = new GraphTreeProvider(state as never, {} as never);
    const children = await provider.getChildren();
    assert.strictEqual(children.length, 1);
    assert.ok(!(children[0] instanceof LoadMoreTreeItem));
  });
});

describe('GraphFilterSession', () => {
  it('pinMaster keeps pagination aligned when the master graph is replaced later', async () => {
    const firstPage = makeFullPage(100);
    const calls: Array<{ maxCount: number; skip: number }> = [];
    const session = new GraphFilterSession(
      async (maxCount, skip) => {
        calls.push({ maxCount, skip });
        return makeFullPage(maxCount);
      },
      () => 200
    );

    const pinned = session.pinMaster({ filters: {}, commits: firstPage, hasMore: true });
    assert.strictEqual(pinned.commits.length, 100);

    // A background refresh replaces the shared master graph with a larger page.
    const replacedMaster = { filters: {}, commits: makeFullPage(200), hasMore: true };
    await session.loadMore(replacedMaster);

    assert.deepStrictEqual(calls, [{ maxCount: 200, skip: 100 }]);
    assert.strictEqual(session.getSnapshot(replacedMaster).commits.length, 300);
  });

  it('pinMaster discards active filters and stale apply results', async () => {
    let releaseApply: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseApply = resolve;
    });
    const session = new GraphFilterSession(
      async () => {
        await gate;
        return [makeCommit('f'.repeat(40))];
      },
      () => 200
    );
    const master = { filters: {}, commits: [makeCommit('m'.repeat(40))], hasMore: false };

    const pendingApply = session.apply({ message: 'old repo' });
    session.pinMaster(master);
    releaseApply?.();
    await pendingApply;

    const snapshot = session.getSnapshot({ filters: {}, commits: [], hasMore: false });
    assert.deepStrictEqual(snapshot.filters, {});
    assert.deepStrictEqual(snapshot.commits, master.commits);
  });

  it('apply loads filtered commits without mutating the master graph snapshot', async () => {
    const masterCommits = [makeCommit('m'.repeat(40))];
    const filteredCommits = [makeCommit('f'.repeat(40))];
    const calls: Array<{ maxCount: number; skip: number; filters?: CommitFilters }> = [];
    const session = new GraphFilterSession(
      async (maxCount, skip, filters) => {
        calls.push({ maxCount, skip, filters });
        return filteredCommits;
      },
      () => 200
    );

    const snapshot = await session.apply({ message: 'fix' });

    assert.deepStrictEqual(snapshot.commits, filteredCommits);
    assert.deepStrictEqual(masterCommits, [makeCommit('m'.repeat(40))]);
    assert.deepStrictEqual(calls, [{ maxCount: 200, skip: 0, filters: { message: 'fix' } }]);
  });

  it('loadMore starts from the master graph length without appending to the master graph', async () => {
    const masterCommits = [makeCommit('a'.repeat(40)), makeCommit('b'.repeat(40))];
    const nextPage = [makeCommit('c'.repeat(40))];
    const calls: Array<{ maxCount: number; skip: number; filters?: CommitFilters }> = [];
    const session = new GraphFilterSession(
      async (maxCount, skip, filters) => {
        calls.push({ maxCount, skip, filters });
        return nextPage;
      },
      () => 200
    );

    const result = await session.loadMore({ filters: {}, commits: masterCommits, hasMore: true });

    assert.deepStrictEqual(result, { commits: nextPage, hasMore: false });
    assert.strictEqual(masterCommits.length, 2);
    assert.deepStrictEqual(calls, [{ maxCount: 200, skip: 2, filters: {} }]);
  });

  it('ignores stale apply results and keeps the newest filter snapshot', async () => {
    const slowCommits = [makeCommit('1'.repeat(40))];
    const fastCommits = [makeCommit('2'.repeat(40))];

    let releaseSlow: (() => void) | undefined;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });

    const session = new GraphFilterSession(
      async (_maxCount, _skip, filters) => {
        if (filters?.branch === 'feature/slow') {
          await slowGate;
          return slowCommits;
        }
        return fastCommits;
      },
      () => 200
    );

    const slowApply = session.apply({ branch: 'feature/slow' });
    const fastSnapshot = await session.apply({ branch: 'feature/fast' });

    assert.deepStrictEqual(fastSnapshot.filters, { branch: 'feature/fast' });
    assert.deepStrictEqual(fastSnapshot.commits, fastCommits);

    releaseSlow?.();
    const staleSnapshot = await slowApply;
    assert.deepStrictEqual(staleSnapshot.filters, { branch: 'feature/fast' });
    assert.deepStrictEqual(staleSnapshot.commits, fastCommits);
  });

  it('ignores stale loadMore results after a newer filter apply', async () => {
    const masterCommits = [makeCommit('a'.repeat(40)), makeCommit('b'.repeat(40))];
    const stalePage = [makeCommit('c'.repeat(40))];
    const filteredCommits = [makeCommit('f'.repeat(40))];

    let releaseLoadMore: (() => void) | undefined;
    const loadMoreGate = new Promise<void>((resolve) => {
      releaseLoadMore = resolve;
    });

    const session = new GraphFilterSession(
      async (_maxCount, skip, filters) => {
        if (skip > 0) {
          await loadMoreGate;
          return stalePage;
        }
        if (filters?.message === 'fresh') {
          return filteredCommits;
        }
        return [];
      },
      () => 2
    );

    const loadMore = session.loadMore({ filters: {}, commits: masterCommits, hasMore: true });
    const freshSnapshot = await session.apply({ message: 'fresh' });

    assert.deepStrictEqual(freshSnapshot.filters, { message: 'fresh' });
    assert.deepStrictEqual(freshSnapshot.commits, filteredCommits);

    releaseLoadMore?.();
    const staleResult = await loadMore;
    const finalSnapshot = session.getSnapshot({
      filters: {},
      commits: masterCommits,
      hasMore: true
    });

    assert.deepStrictEqual(staleResult, { commits: [], hasMore: false });
    assert.deepStrictEqual(finalSnapshot.filters, { message: 'fresh' });
    assert.deepStrictEqual(finalSnapshot.commits, filteredCommits);
  });
});
