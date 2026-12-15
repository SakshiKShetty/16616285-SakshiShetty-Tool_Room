import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Open the single SQLite database and apply connection-level PRAGMAs.
 * WAL is only meaningful for file-backed databases; in-memory databases are
 * supported for tests.
 *
 * @param {string} dbPath absolute file path or ':memory:'
 * @param {{ busyTimeoutMs?: number }} [options]
 */
export function openDatabase(dbPath, options = {}) {
  if (typeof dbPath !== 'string' || dbPath.trim() === '') {
    throw new Error('A database path is required');
  }

  const busyTimeoutMs = Number.isInteger(options.busyTimeoutMs) ? options.busyTimeoutMs : 5000;
  const isMemory = dbPath === ':memory:';

  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  try {
    // foreign_keys must be enabled per connection and outside a transaction.
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
    if (!isMemory) {
      db.exec('PRAGMA journal_mode = WAL;');
    }
    db.exec('PRAGMA synchronous = FULL;');
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Ignore close errors while reporting the original open failure.
    }
    throw error;
  }
}

/**
 * Run a synchronous function inside BEGIN IMMEDIATE ... COMMIT. Business
 * commands use this helper so projections and audit rows commit atomically.
 * Nested transactions are rejected by SQLite and surface as errors.
 *
 * @template T
 * @param {DatabaseSync} db
 * @param {(db: DatabaseSync) => T} fn
 * @returns {T}
 */
export function withImmediateTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The transaction may already have been rolled back by SQLite.
    }
    throw error;
  }
}
