import * as vscode from 'vscode';
import { GitCommand } from '../config/commands';
import { getConfigValue } from '../configuration';
import { Logger } from '../logger';
import { GitService } from '../services/gitService';
import {
  BranchRef,
  CommitFilters,
  ComparePair,
  CompareResult,
  GitOperationState,
  GraphCommit,
  MergeConflictFile,
  StashEntry,
  SubmoduleEntry,
  TagRef,
  WorkingTreeChange,
  WorktreeEntry
} from '../types';
import { RefreshScheduler, RefreshScope } from './refreshScheduler';
import { RepoChangeSet } from '../services/repositoryStateDiff';
import { mapChangeSetToScopes } from './gitEventRouter';

export type { RefreshScope } from './refreshScheduler';

const RECENT_COMPARE_PAIRS_KEY = GitCommand.RecentComparePairsKey;
const LEGACY_RECENT_COMPARE_PAIRS_KEY = 'intelliGit.recentComparePairs';
const COMPARE_VIEW_MODE_KEY = GitCommand.CompareViewModeKey;
const COMPARE_LAYOUT_ORIENTATION_KEY = GitCommand.CompareLayoutOrientationKey;

export type CompareViewMode = 'list' | 'graph';
export type CompareLayoutOrientation = 'vertical' | 'horizontal';

function branchesEqual(a: readonly BranchRef[], b: readonly BranchRef[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left.name !== right.name ||
      left.type !== right.type ||
      left.current !== right.current ||
      left.upstream !== right.upstream ||
      left.ahead !== right.ahead ||
      left.behind !== right.behind ||
      left.lastCommitEpoch !== right.lastCommitEpoch ||
      left.lastCommit?.sha !== right.lastCommit?.sha
    ) {
      return false;
    }
  }
  return true;
}

function tagsEqual(a: readonly TagRef[], b: readonly TagRef[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    const leftRemotes = left.availableOnRemotes ?? [];
    const rightRemotes = right.availableOnRemotes ?? [];
    if (
      left.name !== right.name ||
      left.sha !== right.sha ||
      left.lastCommitEpoch !== right.lastCommitEpoch ||
      leftRemotes.length !== rightRemotes.length ||
      leftRemotes.some((r, idx) => r !== rightRemotes[idx])
    ) {
      return false;
    }
  }
  return true;
}

export class StateStore {
  private static readonly DEFAULT_REFRESH_DEBOUNCE_MS = 250;
  private static readonly REPOSITORY_SWITCH_GRAPH_PREFETCH = 100;
  private _branches: BranchRef[] = [];
  private _tags: TagRef[] = [];
  private _stashes: StashEntry[] = [];
  private _changes: WorkingTreeChange[] = [];
  private _graph: GraphCommit[] = [];
  private _graphHasMore = false;
  private _loadingMoreGraph = false;
  private _compareResult: CompareResult | undefined;
  private _operationState: GitOperationState = { kind: 'none' };
  private _conflicts: MergeConflictFile[] = [];
  private _recentComparePairs: ComparePair[] = [];
  private _worktrees: WorktreeEntry[] = [];
  private _submodules: SubmoduleEntry[] = [];
  private _worktreesLoaded = false;
  private _submodulesLoaded = false;
  private _graphFilters: CommitFilters = {};
  private _graphPageSizeOverride: number | undefined;
  private _refreshEpoch = 0;
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private _changesRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  private autoRefreshContext: vscode.ExtensionContext | undefined;
  private autoRefreshDisposables: vscode.Disposable[] = [];
  private autoRefreshGeneration = 0;
  private readonly visibleScopes = new Set<RefreshScope>();
  private readonly refreshScheduler = new RefreshScheduler((scopes) => this.executeRefresh(scopes));

  constructor(
    private readonly git: GitService,
    private readonly logger: Logger,
    private readonly configuration: vscode.WorkspaceConfiguration,
    private readonly workspaceState: vscode.Memento
  ) {
    const persisted = this.workspaceState.get<ComparePair[]>(
      RECENT_COMPARE_PAIRS_KEY,
      this.workspaceState.get<ComparePair[]>(LEGACY_RECENT_COMPARE_PAIRS_KEY, [])
    );
    this._recentComparePairs = Array.isArray(persisted) ? persisted : [];
    if (
      this._recentComparePairs.length > 0 &&
      !this.workspaceState.get<ComparePair[]>(RECENT_COMPARE_PAIRS_KEY)
    ) {
      void this.workspaceState.update(RECENT_COMPARE_PAIRS_KEY, this._recentComparePairs);
    }
  }

  get branches(): BranchRef[] {
    return this._branches;
  }

  get tags(): TagRef[] {
    return this._tags;
  }

  get stashes(): StashEntry[] {
    return this._stashes;
  }

  get changes(): WorkingTreeChange[] {
    return this._changes;
  }

  get stagedChanges(): WorkingTreeChange[] {
    return this._changes.filter((c) => c.status[0] !== ' ' && c.status[0] !== '?');
  }

  get unstagedChanges(): WorkingTreeChange[] {
    return this._changes.filter((c) => c.status[1] !== ' ');
  }

  get graph(): GraphCommit[] {
    return this._graph;
  }

  get graphHasMore(): boolean {
    return this._graphHasMore;
  }

  get compareResult(): CompareResult | undefined {
    return this._compareResult;
  }

  get operationState(): GitOperationState {
    return this._operationState;
  }

  get conflicts(): MergeConflictFile[] {
    return this._conflicts;
  }

  get recentComparePairs(): ComparePair[] {
    return [...this._recentComparePairs];
  }

  get graphFilters(): CommitFilters {
    return { ...this._graphFilters };
  }

  get worktrees(): WorktreeEntry[] {
    return this._worktrees;
  }

  get submodules(): SubmoduleEntry[] {
    return this._submodules;
  }

  get worktreesLoaded(): boolean {
    return this._worktreesLoaded;
  }

  get submodulesLoaded(): boolean {
    return this._submodulesLoaded;
  }

  async refreshAll(): Promise<void> {
    await this.requestRefresh(['full']);
  }

  requestRefresh(scopes: Iterable<RefreshScope>, options?: { delayMs?: number }): Promise<void> {
    return this.refreshScheduler.request(scopes, options);
  }

  /**
   * Switch repositories: cancel queued refresh/git work for the previous repo,
   * ignore in-flight refresh results via {@link _refreshEpoch}, then load a
   * small graph page for the new selection.
   */
  async switchRepository(rootUri: vscode.Uri): Promise<boolean> {
    if (this.git.samePath(this.git.rootPath, rootUri.fsPath)) {
      return false;
    }
    this._refreshEpoch += 1;
    this.refreshScheduler.cancelPending();
    this.git.cancelInFlightCommands();
    if (!this.git.selectRepository(rootUri)) {
      return false;
    }
    if (this._changesRefreshTimer) {
      clearTimeout(this._changesRefreshTimer);
      this._changesRefreshTimer = undefined;
    }
    this.clearRepositoryState();
    this.disposeAutoRefresh();
    if (this.autoRefreshContext) {
      this.attachAutoRefresh(this.autoRefreshContext);
    }
    this.emitter.fire();

    // Phase 1: unblock graph consumers (Graph view, Filter Graph) quickly with a
    // small first page. Pagination continues from it because hasMore is derived
    // from the same page size. Any refresh coalesced into this run by the
    // scheduler also uses the small page, which is harmless for the same reason.
    this._graphPageSizeOverride = StateStore.REPOSITORY_SWITCH_GRAPH_PREFETCH;
    try {
      await this.requestRefresh(['graph']);
    } finally {
      this._graphPageSizeOverride = undefined;
    }

    // Phase 2: load refs, changes and the visible views in the background. The
    // graph is reloaded at the normal page size only when the Graph view is
    // visible ('full' expands to visible scopes). Callers that need refs
    // must not assume they are loaded when this method resolves.
    this.requestRefresh(['full']).catch((error: unknown) => {
      this.logger.warn(`Background refresh after repository switch failed: ${String(error)}`);
    });
    return true;
  }

  getSaveRefreshDebounceMs(): number {
    return getConfigValue<number>('performance.saveRefreshDebounceMs', 150);
  }

  private getRefreshDebounceMs(): number {
    return getConfigValue<number>(
      'performance.refreshDebounceMs',
      StateStore.DEFAULT_REFRESH_DEBOUNCE_MS
    );
  }

  setRefreshScopeVisible(scope: RefreshScope, visible: boolean): void {
    if (scope === 'full') {
      return;
    }
    if (visible) {
      this.visibleScopes.add(scope);
      void this.requestRefresh([scope]);
    } else {
      this.visibleScopes.delete(scope);
    }
  }

  async refreshVisible(): Promise<void> {
    await this.requestRefresh(['full']);
  }

  private isRefreshStale(startedEpoch: number): boolean {
    return startedEpoch !== this._refreshEpoch;
  }

  private async executeRefresh(requestedScopes: ReadonlySet<RefreshScope>): Promise<void> {
    const startedEpoch = this._refreshEpoch;
    if (!(await this.git.isRepo())) {
      if (this.isRefreshStale(startedEpoch)) {
        return;
      }
      const hadState =
        this._branches.length > 0 ||
        this._tags.length > 0 ||
        this._stashes.length > 0 ||
        this._changes.length > 0 ||
        this._graph.length > 0 ||
        this._compareResult !== undefined ||
        this._operationState.kind !== 'none' ||
        this._conflicts.length > 0 ||
        this._worktrees.length > 0 ||
        this._submodules.length > 0 ||
        this._worktreesLoaded ||
        this._submodulesLoaded;

      this.clearRepositoryState();
      if (hadState) {
        this.emitter.fire();
      }
      return;
    }

    const scopes = this.expandScopes(requestedScopes);
    const previousFingerprint = this.createStateFingerprint(scopes);
    const updates: Array<Promise<void>> = [];

    if (scopes.has('refs')) {
      updates.push(this.loadRefs());
    }
    if (scopes.has('stashes')) {
      updates.push(this.loadStashes());
    }
    if (scopes.has('changes')) {
      updates.push(this.loadChanges());
    }
    if (scopes.has('graph')) {
      updates.push(this.loadGraph());
    }
    if (scopes.has('worktrees')) {
      updates.push(this.loadWorktrees());
    }
    if (scopes.has('submodules')) {
      updates.push(this.loadSubmodules());
    }

    try {
      await Promise.all(updates);
    } catch (error) {
      if (this.isRefreshStale(startedEpoch)) {
        return;
      }
      throw error;
    }
    if (this.isRefreshStale(startedEpoch)) {
      return;
    }
    if (this.createStateFingerprint(scopes) !== previousFingerprint) {
      this.emitter.fire();
    }
  }

  async refreshBranches(): Promise<void> {
    await this.requestRefresh(['refs']);
  }

  async refreshStashes(): Promise<void> {
    await this.requestRefresh(['stashes']);
  }

  async refreshWorktrees(): Promise<void> {
    await this.requestRefresh(['worktrees']);
  }

  async refreshSubmodules(): Promise<void> {
    await this.requestRefresh(['submodules']);
  }

  async refreshChanges(): Promise<void> {
    await this.requestRefresh(['changes']);
  }

  private async loadRefs(): Promise<void> {
    await Promise.all([this.loadBranches(), this.loadTags()]);
  }

  private async loadBranches(): Promise<void> {
    const startedEpoch = this._refreshEpoch;
    const remoteUrlsPromise = this.git.getRemoteFetchUrls().catch(() => new Map<string, string>());
    let locals: BranchRef[] | undefined;

    let phaseAOk = false;
    try {
      locals = await this.git.getLocalBranches();
      if (this.isRefreshStale(startedEpoch)) {
        return;
      }
      if (!branchesEqual(this._branches, locals)) {
        this._branches = locals;
        this.emitter.fire();
      }
      phaseAOk = true;
    } catch (error) {
      this.logger.warn(`Failed to load local branches: ${String(error)}`);
    }

    try {
      const remoteUrls = await remoteUrlsPromise;
      const remotes = await this.git.getRemoteBranches(remoteUrls);
      if (this.isRefreshStale(startedEpoch)) {
        return;
      }
      const merged = phaseAOk ? [...(locals ?? []), ...remotes] : remotes;
      merged.sort((a, b) => {
        if (a.current) {
          return -1;
        }
        if (b.current) {
          return 1;
        }
        if (a.type !== b.type) {
          return a.type === 'local' ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
      });
      if (!branchesEqual(this._branches, merged)) {
        this._branches = merged;
        this.emitter.fire();
      }
    } catch (error) {
      this.logger.warn(`Failed to load remote branches: ${String(error)}`);
    }
  }

  private async loadTags(): Promise<void> {
    const startedEpoch = this._refreshEpoch;
    const availabilityPromise = this.git.getTagAvailabilityByRemote().catch((error) => {
      this.logger.warn(`Failed to compute tag remote availability: ${String(error)}`);
      return new Map<string, Set<string>>();
    });
    try {
      const basic = await this.git.getTagsBasic();
      if (this.isRefreshStale(startedEpoch)) {
        return;
      }
      if (!tagsEqual(this._tags, basic)) {
        this._tags = basic;
        this.emitter.fire();
      }

      const availability: ReadonlyMap<string, ReadonlySet<string>> = await availabilityPromise;
      if (this.isRefreshStale(startedEpoch)) {
        return;
      }
      const enriched = this.git.mergeTagAvailability(basic, availability);
      if (!tagsEqual(this._tags, enriched)) {
        this._tags = enriched;
        this.emitter.fire();
      }
    } catch (error) {
      this.logger.warn(`Failed to load tag list: ${String(error)}`);
    }
  }

  private async loadStashes(): Promise<void> {
    const startedEpoch = this._refreshEpoch;
    const stashes = await this.git.getStashes();
    if (this.isRefreshStale(startedEpoch)) {
      return;
    }
    this._stashes = stashes;
  }

  private async loadWorktrees(): Promise<void> {
    const startedEpoch = this._refreshEpoch;
    const worktrees = await this.git.getWorktrees().catch(() => []);
    if (this.isRefreshStale(startedEpoch)) {
      return;
    }
    this._worktrees = worktrees;
    this._worktreesLoaded = true;
  }

  private async loadSubmodules(): Promise<void> {
    const startedEpoch = this._refreshEpoch;
    const submodules = await this.git.getSubmodules().catch(() => []);
    if (this.isRefreshStale(startedEpoch)) {
      return;
    }
    this._submodules = submodules;
    this._submodulesLoaded = true;
    void vscode.commands.executeCommand(
      'setContext',
      GitCommand.HasSubmodules,
      this._submodules.length > 0
    );
  }

  private async loadChanges(): Promise<void> {
    const startedEpoch = this._refreshEpoch;
    const [changes, operationState, conflicts] = await Promise.all([
      this.git.getChangedFiles(),
      this.git.getOperationState(),
      this.git.getMergeConflicts()
    ]);
    if (this.isRefreshStale(startedEpoch)) {
      return;
    }
    this._changes = changes;
    this._operationState = operationState;
    this._conflicts = conflicts;
    void vscode.commands.executeCommand(
      'setContext',
      GitCommand.OperationState,
      operationState.kind
    );
    void vscode.commands.executeCommand(
      'setContext',
      GitCommand.HasConflicts,
      conflicts.length > 0
    );
  }

  async refreshGraph(filters?: CommitFilters): Promise<void> {
    this._graphFilters = filters ? { ...filters } : this._graphFilters;
    await this.requestRefresh(['graph']);
  }

  private async loadGraph(): Promise<void> {
    const startedEpoch = this._refreshEpoch;
    const maxGraphCommits =
      this._graphPageSizeOverride ?? getConfigValue<number>('maxGraphCommits', 200);
    const graph = await this.git.getGraph(maxGraphCommits, 0, this._graphFilters);
    if (this.isRefreshStale(startedEpoch)) {
      return;
    }
    this._graph = graph;
    this._graphHasMore = graph.length === maxGraphCommits;
  }

  async loadMoreGraph(): Promise<GraphCommit[]> {
    if (this._loadingMoreGraph) {
      return [];
    }
    this._loadingMoreGraph = true;
    try {
      const startedEpoch = this._refreshEpoch;
      const pageSize = getConfigValue<number>('maxGraphCommits', 200);
      const page = await this.git.getGraph(pageSize, this._graph.length, this._graphFilters);
      if (this.isRefreshStale(startedEpoch)) {
        return [];
      }
      this._graph = [...this._graph, ...page];
      this._graphHasMore = page.length === pageSize;
      this.emitter.fire();
      return page;
    } finally {
      this._loadingMoreGraph = false;
    }
  }

  async clearGraphFilters(): Promise<void> {
    this._graphFilters = {};
    await this.requestRefresh(['graph']);
  }

  async compareBranches(leftRef: string, rightRef: string): Promise<CompareResult> {
    const result = await this.git.getCompare(leftRef, rightRef);
    this._compareResult = result;
    this.pushComparePair({ left: leftRef, right: rightRef });
    this.emitter.fire();
    return result;
  }

  clearCompareResult(): void {
    this._compareResult = undefined;
    this.emitter.fire();
  }

  attachAutoRefresh(context: vscode.ExtensionContext): void {
    this.autoRefreshContext = context;
    this.disposeAutoRefresh();
    const generation = ++this.autoRefreshGeneration;
    let watchersRegistered = false;

    const add = (disposable: vscode.Disposable): void => {
      if (generation !== this.autoRefreshGeneration) {
        disposable.dispose();
        return;
      }
      this.autoRefreshDisposables.push(disposable);
      context.subscriptions.push(disposable);
    };

    const handleStateChange = (changeSet: RepoChangeSet): void => {
      const scopes = mapChangeSetToScopes(changeSet);
      if (scopes.size === 0) {
        return;
      }
      void this.requestRefresh(scopes, { delayMs: this.getRefreshDebounceMs() });
    };

    const attachStateListener = async (): Promise<void> => {
      const disposable = await this.git.onRepositoryStateChange(handleStateChange);
      if (disposable) {
        add(disposable);
      }
    };

    const attachFileWatchers = async (): Promise<void> => {
      if (watchersRegistered) {
        return;
      }
      const gitDir = await this.git.getGitDir();
      if (!gitDir) {
        this.logger.warn(
          'VS Code Git Client: .git directory could not be resolved; ' +
            'stashes/worktrees/submodules will refresh only on view focus.'
        );
        return;
      }
      watchersRegistered = true;

      const gitDirUri = vscode.Uri.file(gitDir);
      const workspaceUri = vscode.Uri.file(this.git.rootPath);

      const watch = (
        base: vscode.Uri,
        pattern: string,
        scopes: RefreshScope[]
      ): vscode.FileSystemWatcher => {
        const watcher = vscode.workspace.createFileSystemWatcher(
          new vscode.RelativePattern(base, pattern)
        );
        const handler = (): void => {
          void this.requestRefresh(scopes, { delayMs: 250 });
        };
        watcher.onDidCreate(handler);
        watcher.onDidChange(handler);
        watcher.onDidDelete(handler);
        return watcher;
      };

      [
        watch(gitDirUri, 'refs/stash', ['stashes']),
        watch(gitDirUri, 'logs/refs/stash', ['stashes']),
        watch(gitDirUri, 'worktrees/**', ['worktrees']),
        watch(gitDirUri, 'modules/**', ['submodules']),
        watch(workspaceUri, '.gitmodules', ['submodules']),
        watch(gitDirUri, '{MERGE_HEAD,REBASE_HEAD,CHERRY_PICK_HEAD,REVERT_HEAD}', ['changes']),
        watch(gitDirUri, 'rebase-merge/**', ['changes']),
        watch(gitDirUri, 'rebase-apply/**', ['changes'])
      ].forEach(add);
    };

    // Attach immediately if the repo is already open; re-attach on late open.
    void this.git
      .onRepositoryAvailable(() => {
        void attachStateListener();
        void attachFileWatchers();
      })
      .then((disposable) => {
        if (disposable) {
          add(disposable);
        }
      });

    // Reset the registration flag on close so a re-open reinstalls listeners.
    void this.git
      .onRepositoryClosed(() => {
        watchersRegistered = false;
      })
      .then((disposable) => {
        if (disposable) {
          add(disposable);
        }
      });
  }

  private disposeAutoRefresh(): void {
    this.autoRefreshGeneration += 1;
    this.autoRefreshDisposables.forEach((disposable) => disposable.dispose());
    this.autoRefreshDisposables = [];
  }

  private clearRepositoryState(): void {
    this._branches = [];
    this._tags = [];
    this._stashes = [];
    this._changes = [];
    this._graph = [];
    this._graphHasMore = false;
    this._loadingMoreGraph = false;
    this._compareResult = undefined;
    this._operationState = { kind: 'none' };
    this._conflicts = [];
    this._recentComparePairs = [];
    this._worktrees = [];
    this._submodules = [];
    this._worktreesLoaded = false;
    this._submodulesLoaded = false;
    this._graphFilters = {};
    void vscode.commands.executeCommand('setContext', GitCommand.HasSubmodules, false);
    void vscode.commands.executeCommand('setContext', GitCommand.OperationState, 'none');
    void vscode.commands.executeCommand('setContext', GitCommand.HasConflicts, false);
  }

  private _scheduleRefreshChanges(): void {
    if (this._changesRefreshTimer) {
      clearTimeout(this._changesRefreshTimer);
    }
    this._changesRefreshTimer = setTimeout(() => {
      void this.requestRefresh(['changes']).catch((err) => {
        this.logger.warn(`Auto-refresh changes failed: ${String(err)}`);
      });
    }, 400);
  }

  private expandScopes(requestedScopes: ReadonlySet<RefreshScope>): Set<RefreshScope> {
    const scopes = new Set<RefreshScope>();
    for (const scope of requestedScopes) {
      if (scope !== 'full') {
        scopes.add(scope);
      }
    }

    if (requestedScopes.has('full')) {
      scopes.add('changes');
      scopes.add('refs');
      for (const visibleScope of this.visibleScopes) {
        scopes.add(visibleScope);
      }
    }

    return scopes;
  }

  private createStateFingerprint(scopes: ReadonlySet<RefreshScope>): string {
    const fingerprints: string[] = [];

    if (scopes.has('refs')) {
      fingerprints.push(`refs:${JSON.stringify({ branches: this._branches, tags: this._tags })}`);
    }
    if (scopes.has('stashes')) {
      fingerprints.push(`stashes:${JSON.stringify(this._stashes)}`);
    }
    if (scopes.has('changes')) {
      fingerprints.push(
        `changes:${JSON.stringify({ changes: this._changes, operation: this._operationState, conflicts: this._conflicts })}`
      );
    }
    if (scopes.has('graph')) {
      fingerprints.push(`graph:${JSON.stringify(this._graph)}:${String(this._graphHasMore)}`);
    }
    if (scopes.has('worktrees')) {
      fingerprints.push(
        `worktrees:${String(this._worktreesLoaded)}:${JSON.stringify(this._worktrees)}`
      );
    }
    if (scopes.has('submodules')) {
      fingerprints.push(
        `submodules:${String(this._submodulesLoaded)}:${JSON.stringify(this._submodules)}`
      );
    }

    return fingerprints.join('|');
  }

  private pushComparePair(pair: ComparePair): void {
    const key = `${pair.left}:::${pair.right}`;
    this._recentComparePairs = [
      pair,
      ...this._recentComparePairs.filter((item) => `${item.left}:::${item.right}` !== key)
    ].slice(0, 10);
    void this.workspaceState.update(RECENT_COMPARE_PAIRS_KEY, this._recentComparePairs);
  }

  getCompareViewMode(): CompareViewMode {
    const raw = this.workspaceState.get<string>(COMPARE_VIEW_MODE_KEY, 'list');
    return raw === 'graph' ? 'graph' : 'list';
  }

  async setCompareViewMode(mode: CompareViewMode): Promise<void> {
    await this.workspaceState.update(COMPARE_VIEW_MODE_KEY, mode);
  }

  getCompareLayoutOrientation(): CompareLayoutOrientation {
    const defaultOrientation = getConfigValue<string>('compare.listLayout', 'vertical');
    const fallback: CompareLayoutOrientation =
      defaultOrientation === 'horizontal' ? 'horizontal' : 'vertical';
    const raw = this.workspaceState.get<string>(COMPARE_LAYOUT_ORIENTATION_KEY, fallback);
    return raw === 'horizontal' ? 'horizontal' : 'vertical';
  }

  async setCompareLayoutOrientation(orientation: CompareLayoutOrientation): Promise<void> {
    await this.workspaceState.update(COMPARE_LAYOUT_ORIENTATION_KEY, orientation);
  }
}
