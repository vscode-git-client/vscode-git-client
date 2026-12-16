import * as vscode from 'vscode';
import { GitCommand } from '../config/commands';
import { getConfigValue } from '../configuration';
import {
  handleCommitAction,
  isCommitActionMessage,
  type CommitActionMessage
} from './commitActions';
import { collectBranchNames, sanitizeCommitFilters, serializeCommits } from './commitFilterModel';
import { GraphFilterSnapshot } from './graphFilterSession';
import { renderTemplate } from './templateRenderer';
import { BranchRef, CommitFilters, GraphCommit } from '../types';

export interface GraphFilterRepository {
  id: string;
  label: string;
}

export interface GraphFilterSelection extends GraphFilterSnapshot {
  branches: BranchRef[];
}

export interface GraphFilterInitialState {
  filters: CommitFilters;
  branches: BranchRef[];
  commits: GraphCommit[];
  hasMore: boolean;
  repositories: GraphFilterRepository[];
  selectedRepositoryId: string;
}

/** Callbacks the host uses to push repository-state changes into the open view. */
export interface GraphFilterViewUpdates {
  /** Branch refs finished loading or changed; refresh branch suggestions only. */
  branchesChanged(branches: BranchRef[]): void;
  /** The active repository changed outside the view; discard filters and reload. */
  repositoryChanged(): void;
}

export interface GraphFilterHandlers {
  apply(filters: CommitFilters): Promise<GraphFilterSnapshot>;
  clear(): Promise<GraphFilterSnapshot>;
  selectRepository?(repositoryId: string): Promise<GraphFilterSelection>;
  openCommitDetails(sha: string, subject: string): Promise<void>;
  openCommitRangeDetails(shas: readonly string[]): Promise<void>;
  getCommitFiles(sha: string): Promise<string[]>;
  openFileDiff(sha: string, filePath: string): Promise<void>;
  loadMore(): Promise<{ commits: GraphCommit[]; hasMore: boolean }>;
  getTotalCount(): Promise<number>;
  subscribe?(updates: GraphFilterViewUpdates): vscode.Disposable;
}

type IncomingMessage =
  | { type: 'apply'; filters: CommitFilters; inputRevision?: number }
  | { type: 'clear' }
  | { type: 'selectRepository'; repositoryId: string }
  | { type: 'close' }
  | { type: 'loadMore' }
  | { type: 'openCommitDetails'; sha: string; subject: string }
  | { type: 'openCommitRangeDetails'; shas: string[] }
  | { type: 'loadCommitFiles'; sha: string }
  | { type: 'openCommitFile'; sha: string; filePath: string }
  | { type: 'selectionChange'; count: number; isContinuous: boolean }
  | CommitActionMessage;

export class GraphFilterView {
  private static current: GraphFilterView | undefined;

  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];
  private applyRequestId = 0;
  private currentFilters: CommitFilters = {};
  private handlerSubscription: vscode.Disposable | undefined;

  private constructor(
    private handlers: GraphFilterHandlers,
    private getInitial: () => GraphFilterInitialState
  ) {
    this.panel = vscode.window.createWebviewPanel(
      GitCommand.GraphFilterView,
      'VS Code Git Client: Filter Graph',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true
      }
    );

    this.panel.webview.html = renderTemplate('graphFilterView.hbs', {
      title: 'Filter Graph',
      hint: 'Inline filters with live commit preview. Click a commit to open its details.',
      showApply: true
    });

    this.disposables.push(
      this.panel.webview.onDidReceiveMessage(async (message: unknown) => {
        try {
          await this.handleMessage(message as IncomingMessage);
        } catch (error) {
          void vscode.window.showErrorMessage(
            `VS Code Git Client: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      }),
      this.panel.onDidDispose(() => this.dispose())
    );

    this.subscribeToHandlers();
    this.postInitial();
  }

  static open(
    handlers: GraphFilterHandlers,
    getInitial: () => GraphFilterInitialState
  ): GraphFilterView {
    if (GraphFilterView.current) {
      const current = GraphFilterView.current;
      current.handlers = handlers;
      current.getInitial = getInitial;
      current.applyRequestId++;
      current.currentFilters = {};
      current.subscribeToHandlers();
      current.panel.reveal(vscode.ViewColumn.Active, false);
      current.postInitial();
      return current;
    }
    const view = new GraphFilterView(handlers, getInitial);
    GraphFilterView.current = view;
    return view;
  }

  static async clearCurrentFilters(): Promise<boolean> {
    if (!GraphFilterView.current) {
      return false;
    }
    GraphFilterView.current.applyRequestId++;
    const snapshot = await GraphFilterView.current.handlers.clear();
    GraphFilterView.current.postSnapshot(snapshot);
    return true;
  }

  private subscribeToHandlers(): void {
    this.handlerSubscription?.dispose();
    this.handlerSubscription = this.handlers.subscribe?.({
      branchesChanged: (branches) => {
        void this.panel.webview.postMessage({
          type: 'branches',
          branches: collectBranchNames(branches)
        });
      },
      repositoryChanged: () => {
        this.applyRequestId++;
        this.currentFilters = {};
        this.postInitial();
      }
    });
  }

  private postInitial(): void {
    const { filters, branches, commits, hasMore } = this.getInitial();
    this.postSnapshot({ filters, commits, hasMore }, branches);
  }

  private postSnapshot(
    snapshot: GraphFilterSnapshot,
    branches: BranchRef[] = this.getInitial().branches,
    inputRevision?: number
  ): void {
    const initial = this.getInitial();
    const requestId = this.applyRequestId;
    void this.panel.webview.postMessage({
      type: 'init',
      filters: snapshot.filters,
      branches: collectBranchNames(branches),
      commits: serializeCommits(snapshot.commits),
      hasMore: snapshot.hasMore,
      repositories: initial.repositories,
      selectedRepositoryId: initial.selectedRepositoryId,
      inputRevision,
      virtThreshold: getConfigValue<number>('commitListVirtualizationThreshold', 200)
    });
    void this.handlers.getTotalCount().then((totalCount) => {
      if (requestId !== this.applyRequestId) {
        return;
      }
      void this.panel.webview.postMessage({ type: 'totalCount', totalCount });
    });
  }

  private async handleMessage(message: IncomingMessage): Promise<void> {
    if (!message || typeof message !== 'object') {
      return;
    }
    if (isCommitActionMessage(message)) {
      if (message.action === 'openDetails') {
        const orderedShas = normalizeShas(message.shas ?? [message.sha]);
        if (orderedShas.length > 1) {
          await this.handlers.openCommitRangeDetails(orderedShas);
          return;
        }
      }
      const shouldRefresh = await handleCommitAction(message);
      if (shouldRefresh) {
        const requestId = ++this.applyRequestId;
        const snapshot = await this.handlers.apply(this.currentFilters);
        if (requestId === this.applyRequestId) {
          this.postSnapshot(snapshot);
        }
      }
      return;
    }
    switch (message.type) {
      case 'loadMore': {
        try {
          const { commits, hasMore } = await this.handlers.loadMore();
          void this.panel.webview.postMessage({
            type: 'appendCommits',
            commits: serializeCommits(commits),
            hasMore
          });
        } catch (error) {
          void vscode.window.showErrorMessage(
            `VS Code Git Client: ${error instanceof Error ? error.message : String(error)}`
          );
          void this.panel.webview.postMessage({ type: 'loadMoreError' });
        }
        return;
      }
      case 'apply': {
        const requestId = ++this.applyRequestId;
        const inputRevision =
          typeof message.inputRevision === 'number' ? message.inputRevision : undefined;
        const sanitizedFilters = sanitizeCommitFilters(message.filters);
        this.currentFilters = sanitizedFilters;
        const snapshot = await this.handlers.apply(sanitizedFilters);
        if (requestId !== this.applyRequestId) {
          return;
        }
        this.postSnapshot(snapshot, undefined, inputRevision);
        return;
      }
      case 'clear':
        this.applyRequestId++;
        this.currentFilters = {};
        this.postSnapshot(await this.handlers.clear());
        return;
      case 'selectRepository': {
        if (!this.handlers.selectRepository || !message.repositoryId) {
          return;
        }
        const requestId = ++this.applyRequestId;
        this.currentFilters = {};
        let selection: GraphFilterSelection;
        try {
          selection = await this.handlers.selectRepository(message.repositoryId);
        } catch (error) {
          // The webview already cleared its inputs and entered the loading
          // state; re-sync it with whichever repository is actually active.
          if (requestId === this.applyRequestId) {
            this.applyRequestId++;
            this.postInitial();
          }
          throw error;
        }
        if (requestId !== this.applyRequestId) {
          return;
        }
        this.postSnapshot(selection, selection.branches);
        return;
      }
      case 'close':
        this.panel.dispose();
        return;
      case 'openCommitDetails': {
        const sha = message.sha.trim();
        const subject = message.subject.trim();
        if (!sha) {
          return;
        }
        await this.handlers.openCommitDetails(sha, subject);
        return;
      }
      case 'openCommitRangeDetails': {
        const orderedShas = normalizeShas(message.shas);
        if (orderedShas.length < 2) {
          return;
        }
        await this.handlers.openCommitRangeDetails(orderedShas);
        return;
      }
      case 'loadCommitFiles': {
        const sha = message.sha.trim();
        if (!sha) {
          return;
        }
        const files = await this.handlers.getCommitFiles(sha);
        void this.panel.webview.postMessage({ type: 'commitFiles', sha, files });
        return;
      }
      case 'openCommitFile': {
        const sha = message.sha.trim();
        const filePath = message.filePath.trim();
        if (!sha || !filePath) {
          return;
        }
        await this.handlers.openFileDiff(sha, filePath);
        return;
      }
      case 'selectionChange': {
        if (message.count > 1) {
          void vscode.window.setStatusBarMessage(`${message.count} commits selected`);
        } else {
          void vscode.window.setStatusBarMessage('');
        }
        return;
      }
    }
  }

  private dispose(): void {
    this.handlerSubscription?.dispose();
    this.handlerSubscription = undefined;
    this.disposables.forEach((d) => d.dispose());
    this.disposables = [];
    if (GraphFilterView.current === this) {
      GraphFilterView.current = undefined;
    }
    void vscode.commands.executeCommand('setContext', GitCommand.GraphFilterActive, false);
  }
}

function normalizeShas(values: readonly string[]): string[] {
  return Array.from(
    new Set(values.map((value) => (typeof value === 'string' ? value.trim() : '')).filter(Boolean))
  );
}
