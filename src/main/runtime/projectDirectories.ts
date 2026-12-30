import { lstatSync, mkdirSync, rmdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { assertNotWorkspaceRoot, assertWorkspaceAccess } from './workspaces';

// Plan without mutating the project. Never recreate an existing ancestor that
// disappears while the user is reviewing the change.
export function missingParents(file: string): string[] {
  const missing: string[] = [];
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isDirectory()) throw new Error('目标的父路径不是目录：' + dir);
      return missing.reverse();
    }
    assertWorkspaceAccess(dir, 'write');
    assertNotWorkspaceRoot(dir);
    missing.push(dir);
  }
}

// Only called under the write lock, after approval. Never recursively remove
// a directory or remove one that another writer supplied or replaced.
export class ProjectDirectories {
  private created = new Map<string, { dev: bigint; ino: bigint }>();

  create(parents: string[]) {
    for (const dir of parents) {
      if (this.created.has(dir)) continue;
      assertWorkspaceAccess(dir, 'write');
      assertNotWorkspaceRoot(dir);
      mkdirSync(dir);
      this.created.set(dir, lstatSync(dir, { bigint: true }));
    }
  }

  rollback() {
    const retained: string[] = [];
    for (const [dir, original] of [...this.created].reverse()) {
      try {
        assertWorkspaceAccess(dir, 'delete');
        assertNotWorkspaceRoot(dir);
        const stat = lstatSync(dir, { bigint: true, throwIfNoEntry: false });
        if (!stat) continue;
        if (!stat.isDirectory() || stat.dev !== original.dev || stat.ino !== original.ino) {
          retained.push(dir);
          continue;
        }
        rmdirSync(dir);
      } catch { retained.push(dir); }
    }
    return retained;
  }
}
