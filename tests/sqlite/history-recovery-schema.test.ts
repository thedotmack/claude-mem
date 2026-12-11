import { expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { assertSchemaWriterCompatible, readSchemaWriterStamp, LATEST_SCHEMA_VERSION } from '../../src/services/sqlite/connection.js';

it('fences v79 and v80 writers from guarded history outbox rows', () => {
  const store = new SessionStore(':memory:');
  try {
    expect(store.db.query('SELECT history_epoch FROM sync_content_outbox LIMIT 0').all()).toEqual([]);
    expect(readSchemaWriterStamp(store.db)).toBe(LATEST_SCHEMA_VERSION);
    expect(() => assertSchemaWriterCompatible(store.db, 79)).toThrow('schema v');
    expect(() => assertSchemaWriterCompatible(store.db, 80)).toThrow('schema v');
    expect(store.db.query('SELECT version FROM schema_versions WHERE version = 80').get()).toBeTruthy();
    expect(store.db.query('SELECT version FROM schema_versions WHERE version = 79').get()).toBeTruthy();
    expect(store.db.query('SELECT version FROM schema_versions WHERE version = ?').get(LATEST_SCHEMA_VERSION)).toBeTruthy();
  } finally { store.close(); }
});

import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('upgrades an existing v79 database without losing the prior migration marker', () => {
  const dir = mkdtempSync(join(tmpdir(), 'history-schema-'));
  const file = join(dir, 'test.db');
  try {
    new SessionStore(file).close();
    // Reconstruct the released v79 shape from a fresh synthetic database.
    const old = new Database(file);
    try {
      old.run('ALTER TABLE sync_content_outbox DROP COLUMN history_epoch');
      old.run('DROP TABLE observer_model_calls');
      old.run('DROP TABLE observer_usage_legacy_daily');
      old.run('DROP TABLE observer_usage_tracking');
      old.run('DELETE FROM schema_versions WHERE version > 79');
      old.run('PRAGMA user_version = 79');
    } finally { old.close(); }
    const upgraded = new SessionStore(file);
    try {
      expect(upgraded.db.query('SELECT history_epoch FROM sync_content_outbox LIMIT 0').all()).toEqual([]);
      expect(upgraded.db.query('SELECT version FROM schema_versions WHERE version = 79').get()).toBeTruthy();
      expect(readSchemaWriterStamp(upgraded.db)).toBe(LATEST_SCHEMA_VERSION);
      expect(() => assertSchemaWriterCompatible(upgraded.db, 79)).toThrow('schema v');
    } finally { upgraded.close(); }
    // The upgraded shape remains adoptable by the same binary after restart.
    new SessionStore(file).close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


it('upgrades a v80 observer-usage database, retaining its original cutover and fencing v80 writers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'history-schema-v80-'));
  const file = join(dir, 'test.db');
  try {
    new SessionStore(file).close();
    const old = new Database(file);
    try {
      old.run('ALTER TABLE sync_content_outbox DROP COLUMN history_epoch');
      old.run('DELETE FROM schema_versions WHERE version > 80');
      old.run('PRAGMA user_version = 80');
      old.run('UPDATE observer_usage_tracking SET tracked_since_epoch = 123456789 WHERE id = 1');
    } finally { old.close(); }
    const upgraded = new SessionStore(file);
    try {
      expect(upgraded.db.query('SELECT history_epoch FROM sync_content_outbox LIMIT 0').all()).toEqual([]);
      expect(upgraded.db.query('SELECT tracked_since_epoch FROM observer_usage_tracking WHERE id = 1').get()).toEqual({ tracked_since_epoch: 123456789 });
      expect(upgraded.db.query('SELECT version FROM schema_versions WHERE version = 80').get()).toBeTruthy();
      expect(readSchemaWriterStamp(upgraded.db)).toBe(81);
      expect(() => assertSchemaWriterCompatible(upgraded.db, 80)).toThrow('schema v');
    } finally { upgraded.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
