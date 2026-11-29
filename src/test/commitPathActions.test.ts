import * as assert from 'assert';
import { describe, it } from 'node:test';
import * as vscode from 'vscode';
import { copyCommitPath, copyCommitRelativePath, revealCommitPath } from '../commands/commandController/commitPathActions';
import { CommitFileTreeItem, CommitFolderTreeItem } from '../providers/commitFilesTreeProvider';
import { GraphCommitFileTreeItem, GraphCommitFolderTreeItem } from '../providers/graphTreeProvider';
import { GraphCommit } from '../types';
import pkg from '../../package.json';

describe('commit tree path actions', () => {
  it('uses each file and folder path and its own repository URI', async () => {
    const commit: GraphCommit = { sha: 'abc', shortSha: 'abc', parents: [], refs: [], author: 'A', date: '2026-01-01', subject: 'S' };
    const items = [
      new CommitFileTreeItem('abc', 'dir/file.txt', 'M', undefined, '/repo one'),
      new CommitFolderTreeItem('test', 'dir', [], '/repo one'),
      new GraphCommitFileTreeItem(commit, 'dir/file.txt', 'M', undefined, '/repo two', true),
      new GraphCommitFolderTreeItem(commit, 'dir', [], '/repo two')
    ];
    const originalWrite = vscode.env.clipboard.writeText;
    const originalExecute = vscode.commands.executeCommand;
    const copied: string[] = [];
    const revealed: Array<{ command: string; uri: vscode.Uri }> = [];
    try {
      (vscode.env.clipboard as { writeText: typeof originalWrite }).writeText = async value => { copied.push(value); };
      (vscode.commands as { executeCommand: typeof originalExecute }).executeCommand = (async (command: string, uri: vscode.Uri) => { revealed.push({ command, uri }); }) as typeof originalExecute;
      for (const item of items) {
        await copyCommitPath(item);
        await copyCommitRelativePath(item);
        await revealCommitPath(item);
      }
      assert.deepStrictEqual(copied, ['/repo one/dir/file.txt', 'dir/file.txt', '/repo one/dir', 'dir', '/repo two/dir/file.txt', 'dir/file.txt', '/repo two/dir', 'dir']);
      assert.deepStrictEqual(revealed.map(({ command, uri }) => [command, uri.fsPath]), items.map(item => ['revealInExplorer', item.resourceUri!.fsPath]));
    } finally {
      (vscode.env.clipboard as { writeText: typeof originalWrite }).writeText = originalWrite;
      (vscode.commands as { executeCommand: typeof originalExecute }).executeCommand = originalExecute;
    }
  });

  it('contributes all three actions to both file and folder contexts', () => {
    const menus = pkg.contributes.menus['view/item/context'];
    for (const action of ['copyPath', 'copyRelativePath', 'revealInExplorer']) {
      const entry = menus.find(menu => menu.command === `vscodeGitClient.commit.${action}`);
      assert.ok(entry);
      assert.match(entry.when!, /vscodeGitClient\.graph/);
      assert.match(entry.when!, /graphCommit\(File\|Folder\)/);
      assert.match(entry.when!, /vscodeGitClient\.commitView/);
      for (const context of ['commitViewFile', 'commitViewFolder', 'commitRangeFile', 'workingTreeCompareFile', 'revisionViewFile']) assert.ok(entry.when!.includes(context));
    }
  });
});
