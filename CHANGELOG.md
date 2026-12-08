# Changelog

All notable changes to this project are documented in this file.

## [Unreleased]

### Fixed
- **Filter Graph — Commit ID message filter prioritization** — entering a commit hash (a short or full SHA, at least 4 hex characters) into the Message filter field in Filter Graph view now prioritizes direct commit ID resolution from Git history. Even if the target commit is older than the initial 200-commit window, the extension retrieves and displays the commit directly instead of missing it due to pagination limits.
- **Filter Graph — "Edit Commit Message..." crash** — editing a commit's message threw `Cannot read properties of undefined (reading 'trim')` because the commit-lookup fetched a single commit's metadata via the same code path as branch filtering, which never matches a raw commit SHA and silently returned no data. It now resolves an exact commit SHA directly instead of falling through to branch/remote name matching, and the edit-message command shows a clear error instead of crashing if the lookup still fails.
- **Branch/tag commit-list open latency** — opening a branch or tag history no longer waits for a potentially slow branch refresh (including remote checks) before starting its `git log` query. The view uses cached refs for its initial render while the refresh continues in the background, matching Filter Graph's responsive loading path.
- **Multi-commit cherry-pick ordering** — cherry-picking a multi-commit selection from Filter Graph or Compare Branches previously applied commits in selection order (newest-first, since both views render newest-first), which frequently produced spurious conflicts when a newer commit was applied before the older commit it depended on. Cherry-pick now looks up each selected commit's author date and applies them oldest-first, regardless of the order the view's DOM/selection reports; if the timestamp lookup fails, it falls back to the original selection order.
- **Git Graph TreeView missing "Reset Current Branch to Commit"** — the native Git Graph TreeView commit context menu was missing `Reset Current Branch To Commit`, present only in the Filter Graph webview's context menu. Both now expose the action consistently.
- **Text Compare command registration** — `vscodeGitClient.textCompare.open` is now registered before the repository-context check so the Git-agnostic command is available even when no workspace folder is open.
- **Text Compare premature close** — the session no longer disposes immediately on open when VS Code is still settling tabs between `openTextDocument` and `vscode.diff`. A `sessionSettled` flag defers the standalone-tab balance check until after the diff editor stabilises.
- **Compare Branches — Message filter missing commit ID matching** — the "Message" field only fuzzy-matched the commit subject, so pasting a commit SHA (full or short) found nothing, unlike Filter Graph's equivalent field. It now also matches against the commit hash, same as Filter Graph.

### Changed
- **Copy commit hashes and messages ordering** — copying commit IDs or messages from Filter Graph or Compare Branches now copies in reverse view order (time ascending, oldest-first) by default; holding `Shift` while clicking reverses back to view order (newest-first).

### Added
- **Filter Graph — repository picker** — in workspaces with initialized submodules, Filter Graph shows a repository dropdown next to `Clear Filters`. Choosing a repository switches the active repository (the same as `Select Repository`), clears the filters and shows the new repository's graph as soon as its first page is loaded. Branch suggestions fill in when refs finish loading in the background. The view also follows repository switches made elsewhere (SCM, `Select Repository`, Submodules view) instead of showing stale commits. Opening Filter Graph never changes the active repository.
- **Commit context menu — Shift+Click to reverse copy order** — in Filter Graph and Compare Branches, holding `Shift` while clicking `Copy Commit Hash(es)` or `Copy Commit Message(s)` on a multi-commit selection copies the hashes/messages in reverse order.
- **Text Compare** — new generic, Git-agnostic comparison command. Open `Text Compare: Compare Files...` from the Command Palette, or right-click a file in the Explorer and choose `Text Compare`. Each side can be a workspace file, the current clipboard contents, or an empty buffer. Both sides open as editable temporary untitled files and are discarded when the comparison tab closes.
- **Explorer directory timeline** — folder context menus now include `Open Directory Timeline`, listing every commit that changed any nested child file under the selected directory. Commits stream into the view as `git log` produces them rather than waiting for the full path-filtered history, so the first batch is visible almost immediately on large repositories. The header shows `Loading commits... N loaded so far` during streaming and switches to `Matching commits: N (all loaded)` with the exact total when the stream completes. There is no commit cap — git log runs until the last reachable commit.
- **Commit list virtualization** — Directory Timeline, branch/tag history, and the Filter Graph webview now render only the rows in (and near) the viewport once the filtered list crosses `vscodeGitClient.commitListVirtualizationThreshold` (default `200`, set to `0` to disable). Top and bottom spacer rows keep the scrollbar accurate, so scrolling 10 000-commit histories stays smooth. (Limitation: row selection lives in the DOM, so commits scrolled outside the virtual window lose their selected state.)
- **Branches view remote delete** — remote group context menus now include `Delete this remote`, with confirmation before running `git remote remove`.
- **Git Graph pagination** — Git Graph TreeView and Filter Graph webview now load commits incrementally. In the tree view a "Load More..." item appears at the bottom when additional commits are available; click it to load the next page. In the Filter Graph webview, scroll to the bottom of the commit list to automatically load the next page; the header shows "(scroll to load more)" while more pages remain. `maxGraphCommits` now controls the page size (commits per page) rather than a hard cap — commits accumulate as pages are loaded.
- **Compare Branches — Message filter (fuzzy)** — new "Message" field in the filter row, before "Author", uses case-insensitive subsequence matching (type "mvw" to match "Move View Wrapper").
- **Compare Branches — Graph mode** — new List / Graph toggle in the filter row. Graph mode renders an inline SVG showing the two branches diverging from their merge base (left lane, right lane, joined at the bottom). Existing filters dim non-matching commits in graph mode so the topology stays visible; clicking a node opens commit details the same as a list row click. The selected mode persists per workspace.
- **Compare Branches — Horizontal/Vertical layout toggle** — new button group next to the List/Graph toggle, visible only in List mode, to switch the two branches' commit tables between stacked (Vertical, default) and side-by-side (Horizontal). The choice persists per workspace; `vscodeGitClient.compare.listLayout` sets the initial default for a workspace that hasn't toggled yet.
- **Compare Branches — Refresh** — the compare webview now has a refresh button that refetches commits for the current left/right refs without reopening the panel and recovers cleanly if the refresh fails.
- **Compare with Revision — QuickPick refresh** — the revision picker now opens from cached refs first, lazily loads refs when empty, and offers a refresh button to update stale or partially loaded branch/tag lists without closing the picker.
- **Compare with Revision — Swap direction** — diff tabs opened by VS Code Git Client now expose `Swap Compare Direction` from the editor/tab context menu, reopening the same file comparison with left and right revisions reversed.
- **Compare with Revision — Default direction setting** — `vscodeGitClient.compareWithRevision.defaultDirection` now controls the default side order for revision diffs. The default `forward` opens `working tree ↔ selected revision`; set `reverse` to open `selected revision ↔ working tree`.
- **Search Branches & Tags refresh** — the branch/tag search panel now has a refresh button beside the filter input and a `Refresh` entry in its webview context menu.
- **Sparse repository view auto-collapse** — Worktrees and Submodules now auto-collapse after loading when the repository only has the main/current worktree and no submodules.
- **Force SSH Pull** — new `vscodeGitClient.git.sshPull.github` / `.gitlab` / `.bitbucket` / `.custom` commands (also in Quick Git Actions) pick a remote, rewrite its HTTPS URL to the matching SSH form for GitHub, GitLab, Bitbucket, or a typed custom host, then pull over SSH.

### Changed
- **Stash command IDs migrated away from Shelve wording** — introduced `vscodeGitClient.scm.stashResource` and `vscodeGitClient.stash.popToWorkingTree` as the canonical command IDs for SCM stash and stash-pop actions. Existing IDs (`vscodeGitClient.scm.shelveResource`, `vscodeGitClient.stash.unshelve`) remain registered as compatibility aliases so existing keybindings/integrations keep working.
- **`CommandController` refactored** — the 2424-line `register()` method was decomposed: 25 complex inline command callbacks were extracted into named private methods (`handleCherryPick`, `handleEditCommitMessage`, `handleOperationContinue`, `handleCompareWithRevision`, etc.), 21 closure-scoped type guards (`toBranchName`, `toCommitSha`, `toGraphCommitShas`, etc.) promoted to private methods, and 3 near-identical command groups consolidated (conflict resolution trio → `handleConflictResolve`, stash apply/pop → `handleStashApplyPop`, remote URL setter → `handleSetRemoteUrl`). The `register()` method shrank to ~826 lines (66% reduction) while preserving all 127 command IDs, legacy `intelliGit.*` aliases, and error-handling behaviour. See `docs/changelogs/command-controller-refactor.md` for the full phase-by-phase report.
- **Worktree creation flow** — Worktree creation now uses the branch/tag/revision picker for local branches, remote branches, tags, and typed revisions, then opens a folder picker for the destination path instead of asking users to type the path manually. Empty selected folders are used directly; non-empty selected folders are treated as parent folders and receive an auto-named child folder based on the current worktree folder and selected ref, with a clear error if that child path already exists.
- **Commit Details no longer hides sibling views** — opening Commit Details previously removed `Git Graph`, `Worktrees`, and `Submodules` from the activity bar container because the underlying `when` clause hides views entirely (VS Code has no public API to programmatically collapse a section). All four views are now always present and the user collapses or resizes them manually like any other side-bar view.
- **Close button on Commit Details header** — Commit Details now exposes a `Close Commit Details` ($(close)) action in its view title menu. Clicking it dismisses the Commit Details section (it reappears the next time you open a commit). The previous default collapse-all chevron only collapsed file folders inside the tree, which gave the impression the header button "did nothing".
- **Search Branches & Tags loading count** — the search panel now shows the available branch/tag result count as soon as cached or partially refreshed refs arrive, instead of keeping the count label on `Loading...` until every refs phase completes.
- **Search Branches & Tags result clicks** — clicking a branch or tag result now opens its action menu instead of immediately checking it out.
- **Branches view remote actions** — The Remote section now exposes `Add Git remote` as a plus button on the section header, matching the existing Tags create action.
- **Branches/Search actions** — Branches now distinguish local and remote branch context menus so local-only actions (rename/delete/track/untrack) do not appear for remote refs. Search Branches & Tags now uses tag-specific actions for tag rows instead of routing them through branch actions.
- **Compare Branches graph selection parity** — Graph mode now keeps the same row-selection behavior as List mode, including `Shift`/`Ctrl`/`Cmd` multi-select and `Cmd/Ctrl+A` for visible commits in the active pane.
- **Commit file rename diffs** — commit file diff actions now preserve rename source paths, so renamed files compare the old path from the parent against the new path in the selected commit instead of appearing as an add/delete-only diff.
- **Commit context menu — multi-commit labels** — in Filter Graph and Compare Branches, the commit context menu actions that support a multi-commit selection (`Open Details`, `Copy Commit Hash`, `Copy Commit Message`, `Create Patch...`, `Cherry-Pick`, `Revert Commit`) now relabel themselves with the plural form and selection count (e.g. `Revert Commit` → `Revert 3 Commits`) when more than one commit is selected, instead of always showing the singular label.
- **Filter Graph clear reliability** — clearing active Filter Graph filters now cancels pending debounced apply requests before posting the clear request, preventing stale typed filters from reappearing after Clear.
- **Filter Graph isolation** — typing in Filter Graph fields now filters only the Filter Graph webview session; the native Git Graph TreeView remains the master commit list and is no longer replaced by Filter Graph results.
- **Filter Graph ref scope** — unfiltered graph loading now includes commits from all local and remote-tracking refs, so Filter Graph can view/filter commits across both local and remote branches instead of only current-branch history.
- **Filter Graph branch-input reliability** — branch filtering now prefers exact branch refs when a full branch name is entered (preventing accidental sibling-branch matches), while still supporting partial branch keywords. Concurrent apply responses are now stale-safe, preventing in-progress typing from being overwritten by late filter responses.
- **Filter Graph logic fixes** — branch-filtered results no longer get incorrectly narrowed again by decorated refs in the webview, fast branch-name typing is protected from stale filter responses, stale scroll-pagination responses no longer append into newer filter sessions, empty states remain visible during pagination, and multi-selected commits now keep supported copy actions enabled in the shared context menu.
- **Commit Details behavior consolidation** — commit clicks from Git Graph, Filter Graph, Compare Branches, and commit-list webviews now share the same toggle behavior: click a commit to show details, click the same commit again to hide the details pane, click a different commit to replace the current details.
- **Commit Details range selected-change actions** — merged/range diffs opened from Compare Branches or Filter Graph now expose the same multi-selected change actions as normal commit diffs: `Open Diffs`, `Revert Selected Changes`, `Cherry-pick Selected Changes`, and `Create Patch`.
- **Commit Details selected-change context actions** — `Open Diffs` now applies to multi-selected rows, `Create Patch` is now branch-aware (enabled only when the commit is not on current `HEAD` ancestry), and patch creation now offers save-to-file or copy-to-clipboard output before applying to the working tree.
- **Commit Details working-tree compare context menu** — file and folder rows shown after comparing a folder with a revision now expose `Open Diffs`, `Revert Selected Changes`, and `Create Patch`, with multi-selection support. Folder rows act as groups for all changed files inside them.
- **Apply Patch command** — added `vscodeGitClient.commit.applyPatch` for Command Palette usage (`Apply Patch to Working Tree`) with clipboard-or-file input, working-tree patchability checks, and IntelliJ-style `Nothing to cherry pick.` messaging when patch content is already present.
- **Branches view — parallel cached loading** — branch and tag refreshes now start together and publish into `StateStore` as soon as each slice is ready. Basic tags appear without waiting for remote-availability checks, then update with remote indicators when those slower checks finish.
- **Selected commit-file changes** — `Cherry-pick Selected Changes` and `Revert Selected Changes` now apply the selected file patch into the current checkout instead of auto-creating a commit, and expanded Git Graph file rows expose the same selected-file actions as Commit Details.
- **Auto-refresh on external git changes** — Branches, Graph, Stashes, Worktrees, Submodules, and the working-tree change list now refresh automatically when git state changes outside the extension (terminal checkouts, stashes, worktree mutations, submodule init/update, rebase/merge/cherry-pick start/abort). Refreshes are scoped to what actually changed (HEAD ref/commit, working tree, index, merge) and remain serialised through the existing refresh scheduler — no broad `.git/**` watcher was reintroduced. Redundant VS Code Git API state events with no diff are now ignored.
- Renamed the extension command/view/configuration prefix from `intelliGit.*` to `vscodeGitClient.*`, including contributed commands, view container IDs, view IDs, context keys, settings, webview IDs, and docs.
- Rebranded user-visible extension surfaces to `VS Code Git Client`.
- Added compatibility fallback for existing `intelliGit.*` user settings and workspace state, and hidden command aliases for already-active extension sessions.
- **Compare Branches — Layout** — the "Exclude message (regex)" field moved to a second row alongside the existing checkboxes and export button, freeing room on the first row for the new "Message" filter.
- **Submodule operations stream output and can be cancelled** — `Init`, `Update`, `Update Recursive`, `Sync`, `Deinit`, `Checkout Recorded`, and `Pull Tracked Branch` now run with no fixed timeout and stream `git` output live to the `VS Code Git Client` Output channel. A VS Code progress notification with a `Cancel` button drives each operation; cancelling kills the running `git` child process. Bulk operations (`Init All`, `Update All`, `Update Recursive`, `Sync All`) auto-reveal the Output channel; per-submodule operations stream silently. On non-zero exit, a warning toast offers a `Show Output` action to jump to the log.

## [0.15.5] - 2026-05-11

### Changed
- **Branch/Tag commit list open latency** — opening commits from the Branches tree (`Open Branch Commits` / `Open Tag Commits`) now opens the editor tab immediately, shows a loading state, and then hydrates commit data asynchronously (preferring currently cached state data for initial paint before Git fetch completes).
- **Compare with Revision multi-file selection** — when multiple files are selected in Explorer, `Compare with Revision…` now applies to all selected files (not only the first one) and opens a diff for each selected file using the same picked revision.
- **Operation feedback latency** — successful cherry-pick notifications and cherry-pick/merge/rebase conflict warnings are now shown immediately after Git reports the outcome, before the heavier full state refresh completes. This avoids multi-second delayed toasts on Windows while still refreshing extension state and opening conflict files afterward.
- **Remote URL update latency** — changing a remote URL now shows the success notification immediately after `git remote set-url` completes, before branch refresh finishes.
- **Cherry-pick commit notifications** — `vscodeGitClient.graph.cherryPick` now reports explicit outcomes with IDE-style feedback: success, conflict (with resolve + Continue/Abort guidance), failure, and nothing-to-cherry-pick (already applied/empty), including multi-commit summary handling.
- **Cherry-pick conflict workflow** — when cherry-pick hits conflicts (including `unmerged files` states), VS Code Git Client now shows a dedicated conflict warning, auto-opens conflict files in merge editors when possible, falls back to opening SCM for unresolved listing, and surfaces bottom status-bar actions for `Continue` / `Abort` while a cherry-pick is active.
- **Rebase conflict/iteration workflow** — starting or continuing rebase now handles conflict errors explicitly, opens conflict files in merge editors (with SCM fallback), supports step-by-step continuation through multi-commit rebases, and keeps `Abort` available throughout the operation.
- **Operation status bar actions** — bottom status bar controls are now unified for both `rebase` and `cherry-pick`, exposing `Continue` / `Skip` / `Abort` while active and showing rebase step progress on `Continue` when available.
- **Git Graph commit details action** — `Open Commit Details` from the Git Graph tree no longer opens an ad-hoc markdown text document; it now loads the Commit Details sidebar and immediately opens the first changed file diff.
- **Removed custom file-history action** — dropped `vscodeGitClient.fileHistory.open` from command registration and Explorer context menu because VS Code Timeline already covers file/folder history workflows.
- **Git Graph commit-row labeling** — commit rows in Git Graph now keep the title focused on the subject and move a 7-character commit hash into trailing metadata.
- **Go to Parent Commit behavior** — when the parent commit is outside the current graph cache, the action now still opens Commit Details view (instead of a temporary markdown document) and focuses the first changed-file diff.
- **Compare Branches commit context menu layering/placement** — raised menu z-index and improved viewport-aware clamping so commit context menu (including `Go to Parent Commit`) stays visible near bottom edges.
- **Compare Branches continuous multi-select details** — selecting a continuous commit range in the same compare pane now opens one merged Commit Details view showing net file changes across the selected span, and file clicks open range diffs (`oldest^ ↔ newest`) instead of per-commit-only details.
- **Filter Graph multi-select details** — selecting multiple commits in Filter Graph now opens merged Commit Details range output (net file changes across the selected commit span) instead of only single-commit details.
- **Filter Graph filter UX polish** — fixed per-field clear-button alignment to match Compare Branches styling, removed footer `Cancel / Clear Filters / Apply` buttons in Filter Graph, and made field changes apply filters immediately with lightweight debounce.
- **Compare/Filter commit-list parity** — Compare Branches panes and Filter Graph preview now share the same commit-table markup and base row/column styling (graph glyph, sticky author/date columns, hover/selection states) via common Handlebars partials.
- **View refresh action placement** — removed refresh icon buttons from VS Code Git Client view toolbars (Branches/Stashes/Graph/Worktrees/Submodules), added per-view `Refresh` entries to each view title context menu (`...` / right-click), removed the first refresh button from Submodules, and changed `Update All Submodules` toolbar action to an `arrow-down` icon.
- **Edit commit message across commit surfaces** — enabled `Edit Commit Message...` in shared commit context menu used by Git Graph, Compare Branches, and Filter Graph. The action now opens a rewrite flow that updates the selected commit message (via automated interactive rebase) instead of staying disabled.
- **Commit Details selected-files context menu** — added `Create Patch` to the Commit Details tree so multi-file selections now expose IDE-style patch preview alongside branch-aware `Revert selected changes` / `Cherry-pick selected changes`.

### Fixed
- **Rebase current onto branch** — `Rebase Current Onto Branch` now runs through the extension's git CLI runner instead of VS Code's Git API wrapper, avoiding generic `Failed to execute git` failures and preserving the extension's rebase conflict handling for local and remote refs.

## [0.15.4] - 2026-05-10

### Changed
- **Submodule view toolbar** — "Init All Submodules" button now renders as a refresh icon (`$(refresh)`) instead of a text label, consistent with other icon-only toolbar actions.
- **Activation events** — removed four redundant `onView` entries (`vscodeGitClient.commitView`, `vscodeGitClient.graph`, `vscodeGitClient.worktrees`, `vscodeGitClient.submodules`) from `package.json`. VS Code fires these simultaneously with `vscodeGitClient.branches` when the VS Code Git Client panel opens, so only one is needed; `vscodeGitClient.commitView` was dead code because the view requires the `vscodeGitClient.commitViewVisible` context which is only set inside `activate()`.
- **Commit multi-select across graph surfaces** — Filter Graph, Compare Branches, and shared commit-list webviews now support `Shift`/`Ctrl`/`Cmd` multi-selection; their commit context menu keeps existing options but disables actions that do not support batch execution. Git Graph tree context menu now also disables single-commit-only actions during multi-selection, while batch-capable actions apply to all selected commits.
- **Compare Branches filters** — added an `Exclude message (regex)` field between `Author` and date filters, renamed date labels to English (`From date`, `To date`), and added two advanced toggles under the filter row: `Ignore merge commits` and `Matching messages` (`author + date time + message`) to hide likely cherry-picked duplicates.
- **Compare Branches shortcuts + export** — in the compare webview, `Cmd/Ctrl+A` now selects all visible commits in the active pane, `Esc` clears selection, and the export button now follows `vscodeGitClient.compare.exportFormat`: `Export CSV` by default (writes two branch-specific CSV files) or `Export Excel` (writes one `.xlsx` with two sheets named after the compared branches).

### Fixed (Windows performance)
- **Watcher strategy simplification** — removed `.git/*`, worktree/submodule, and window-focus auto-refresh watchers from `stateStore.ts`; VS Code Git Client now relies on VS Code Git repository-state events and save-triggered updates to avoid watcher-driven refresh storms.
- **Parallel operation-state detection** — `GitService.getOperationState()` now runs all five `.git` directory existence checks (`rebase-merge`, `rebase-apply`, `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`) in a single `Promise.all()` instead of sequentially. On the happy path (no active operation) this reduces 5 serial file-system round-trips to 1, cutting 50–250 ms of latency per change-refresh cycle on machines with Windows Defender active.
- **Gutter-marker config caching** — `GutterDecorationController` now caches `gutterMarkers.maxLineCount` and `gutterMarkers.maxFileSizeKb` in constructor-initialised fields and refreshes them only when `onDidChangeConfiguration` fires. Previously `getConfiguration()` was called on every debounced gutter update (every 250 ms while typing).
- **Save-event debounce** — `onDidSaveTextDocument` in `extension.ts` now schedules `requestRefresh(['changes'], { delayMs: 150 })` instead of calling `refreshChanges()` immediately, coalescing rapid saves produced by format-on-save toolchains.
- **Configurable refresh debouncing** — debounce delays are now configurable through `vscodeGitClient.performance.refreshDebounceMs` and `vscodeGitClient.performance.saveRefreshDebounceMs`, so auto-refresh pressure can be tuned without code changes.
- **SCM state feedback-loop prevention** — `GitService.getChangedFilesFromVsCodeGit()` no longer invokes `repository.status()` on every VS Code Git Client refresh cycle; this avoids re-triggering VS Code Git state-change events and prevents continuous reload churn in the default Source Control view.
- **VS Code Git Client view churn reduction** — `StateStore.executeRefresh()` now emits tree-refresh events only when the refreshed slices actually changed, preventing continuous redraws in the VS Code Git Client container when watcher/repository-state events fire without data changes.

## [Unreleased] - 2026-04-18

### Added
- Bootstrapped a full VS Code extension project in TypeScript with compile/lint setup.
- Added Activity Bar container `VS Code Git Client` with three sidebar sections:
  - Branches
  - Stashes
  - Git Graph
- Added core architecture modules:
  - `gitService` (native Git CLI wrapper, logging, timeout handling)
  - `stateStore` (cached branch/stash/graph/compare state + auto-refresh)
  - Tree providers for branches, stashes, and graph
  - Command controller with centralized command registration and error handling
  - Editor orchestrator for merge/diff/compare workflows
- Added branch management features:
  - checkout, create, rename, delete
  - track/untrack upstream
  - merge into current, rebase current onto target
  - reset current branch to commit (soft/mixed/hard with confirmation)
  - compare with current branch
  - branch search/filter
- Added stash workflows:
  - list stashes with metadata
  - create stash (include untracked / keep index)
  - apply, pop, drop, rename, patch preview
- Added Git graph workflows:
  - commit list with metadata and ref display
  - commit context menu actions for copying commit ID and commit message
  - commit details view
  - checkout commit, create branch at commit
  - cherry-pick commit, cherry-pick range, revert commit
  - interactive rebase from selected commit
  - graph filtering by branch/author/message/date
- Added main-pane workflows:
  - 3-way merge orchestration via built-in VS Code merge editor
  - side-by-side diff flows (HEAD/INDEX/WORKTREE and ref-to-ref)
  - branch comparison webview with commit/file summaries and diff drill-down
- Added cross-cutting Git actions:
  - quick actions palette
  - push/pull with incoming/outgoing preview
  - fetch --prune
  - partial staging (`git add -p`), stage file, unstage file
  - amend commit
  - file history and blame commands
  - compare with revision from Explorer context menu (file/folder), including grouped revision picker and SHA-prefix lookup
- Added guardrails:
  - destructive operation confirmations for risky Git commands
  - deterministic state refresh after mutating operations
- Added persistent recent branch-compare pairs in workspace state.
- Added initial test scaffold (`src/test/gitParsing.test.ts`).

### Changed
- VS Code Git Client now activates lazily from its views and commands instead of doing a full Git refresh at VS Code startup.
- Reworked state refreshes to be scoped and coalesced, so save/focus changes update working-tree state without reloading all Git views.
- Reduced Windows Git process pressure with an internal Git command queue and lazy loading for expensive branch, tag, stash, worktree, and submodule details.
- Gutter markers now skip generated folders and large files using configurable size and line-count limits.
- Removed user-visible `VS Code Git Client:` prefix from command titles for cleaner command palette entries.
- Enhanced Git Graph UX:
  - each commit node is now expandable (caret toggler)
  - expanding a commit shows changed files
  - selecting a changed file opens side-by-side diff in the main pane (commit vs parent)
- Added commit form through VS Code SCM integration:
  - shows `Staged Changes` and `Changes`
  - supports commit message input
  - changed files in commit form open side-by-side diff in main pane
  - resource-level stage/unstage actions
- Added commit shortcut support aligned with default SCM behavior:
  - `Ctrl+Enter` (Windows/Linux)
  - `Cmd+Enter` (macOS)

### Fixed
- Fixed Windows submodule command path handling by resolving submodule working directories with platform-aware path utilities.
- Fixed Git `--format` argument handling to prevent errors like:
  - `fatal: ambiguous argument '%m?...'`
- Updated all relevant Git commands to use safe format argument forms.
- Replaced brittle output separators with safer delimiters for parsing stability.
- Improved ahead/behind parsing from upstream tracking output.
- Fixed staged/unstaged status parsing from `git status --porcelain`.
- Fixed stash listing behavior when no stash exists (now returns empty list safely).
- Fixed and stabilized lint configuration for ESLint v9+ flat config (`eslint.config.cjs`).

### Project/Tooling
- Added:
  - `package.json` extension contributions (views, commands, menus, keybindings)
  - `tsconfig.json`
  - `eslint.config.cjs`
  - `.vscodeignore`
  - extension icon and media assets
  - full source tree under `src/`
- Added/updated docs in `README.md` to reflect implemented capabilities and scope.
