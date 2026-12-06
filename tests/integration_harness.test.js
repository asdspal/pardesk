import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

describe('integration harness', () => {
  it('opens an isolated in-memory SQLite database', () => {
    const db = new Database(':memory:');
    expect(db.prepare('SELECT 1 AS ok').get().ok).toBe(1);
    db.close();
  });
});
