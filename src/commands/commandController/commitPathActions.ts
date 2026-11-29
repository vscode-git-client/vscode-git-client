import * as vscode from 'vscode';

type PathItem = { resourceUri: vscode.Uri; filePath?: string; folderPath?: string };

function asPathItem(value: unknown): PathItem | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Partial<PathItem>;
  if (!item.resourceUri || typeof item.resourceUri.fsPath !== 'string') return undefined;
  if (typeof item.filePath !== 'string' && typeof item.folderPath !== 'string') return undefined;
  return item as PathItem;
}

export async function copyCommitPath(value: unknown): Promise<void> {
  const item = asPathItem(value);
  if (item) await vscode.env.clipboard.writeText(item.resourceUri.fsPath);
}

export async function copyCommitRelativePath(value: unknown): Promise<void> {
  const item = asPathItem(value);
  if (item) await vscode.env.clipboard.writeText(item.filePath ?? item.folderPath!);
}

export async function revealCommitPath(value: unknown): Promise<void> {
  const item = asPathItem(value);
  if (item) await vscode.commands.executeCommand('revealInExplorer', item.resourceUri);
}
