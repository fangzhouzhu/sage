import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Task } from '../taskRunner';
import { readJsonWithBackup } from '../runtime/persistence';

// One host owns the task map. Open only for the transaction so profile moves
// and cold backup copies never inherit a live handle or an outstanding WAL.
function transaction<T>(legacy: string, work: (db: Database.Database) => T): T {
  const db = new Database(join(dirname(legacy), 'tasks.sqlite'));
  try {
    db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_schema(version INTEGER PRIMARY KEY CHECK(version=1));
      CREATE TABLE IF NOT EXISTS task_events(run TEXT NOT NULL, seq INTEGER NOT NULL, event TEXT NOT NULL, PRIMARY KEY(run,seq));
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_runs(
        run TEXT PRIMARY KEY, task TEXT NOT NULL, phase TEXT NOT NULL, pending TEXT, receipts TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS task_runs_task ON task_runs(task);
    `);
    const result = work(db);
    db.exec('COMMIT');
    return result;
  } finally { db.close(); }
}

function replace(db: Database.Database, tasks: Task[]) {
  db.exec('DELETE FROM tasks');
  const insert = db.prepare('INSERT INTO tasks(id,snapshot) VALUES (?,?)');
  const run = db.prepare('INSERT OR REPLACE INTO task_runs(run,task,phase,pending,receipts) VALUES (?,?,?,?,?)');
  const event = db.prepare('INSERT OR IGNORE INTO task_events(run,seq,event) VALUES (?,?,?)');
  for (const task of tasks) {
    if (typeof task?.id !== 'string' || !task.id) throw new Error('任务 ID 无效。');
    insert.run(task.id, JSON.stringify(task));
    const state = task._workflow;
    if (state?.events && state.eventSequence) {
      let seq = state.eventSequence - state.events.length;
      for (const item of state.events) event.run(state.runId,++seq,JSON.stringify(item));
    }
    if (state?.version === 2 && state.runId)
      run.run(state.runId, task.id, state.phase, state.pending ? JSON.stringify(state.pending) : null,
        JSON.stringify({ steps: state.steps, results: state.receipts }));
  }
  db.exec('DELETE FROM task_runs WHERE task NOT IN (SELECT id FROM tasks); DELETE FROM task_events WHERE run NOT IN (SELECT run FROM task_runs)');
}

export function loadTaskStore(legacy: string): Task[] {
  return transaction(legacy, db => {
    if (!db.prepare('SELECT version FROM task_schema WHERE version=1').get()) {
      const data = readJsonWithBackup<Task[] | null>(legacy, null);
      if (!Array.isArray(data) && (existsSync(legacy) || existsSync(legacy + '.bak')))
        throw new Error('旧任务文件读取失败。');
      replace(db, data ?? []);
      db.exec('INSERT INTO task_schema(version) VALUES (1)');
    }
    return (db.prepare('SELECT snapshot FROM tasks ORDER BY rowid').all() as { snapshot: string }[])
      .map(row => JSON.parse(row.snapshot) as Task);
  });
}

export function commitTasks(legacy: string, tasks: Task[]) {
  transaction(legacy, db => {
    if (!db.prepare('SELECT version FROM task_schema WHERE version=1').get()) throw new Error('任务库未初始化。');
    replace(db, tasks);
  });
}
