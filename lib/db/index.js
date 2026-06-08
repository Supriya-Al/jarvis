/**
 * SQLite persistence for supplier conversations.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const DB_PATH = process.env.JARVIS_DB_PATH || path.join(DATA_DIR, 'jarvis-conversations.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

let db = null;

function nowIso() {
  return new Date().toISOString();
}

function newId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function initDb() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let Database;
  try {
    Database = require('better-sqlite3');
  } catch (e) {
    throw new Error(
      'better-sqlite3 is required for conversations. Run: npm install better-sqlite3'
    );
  }
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schema);
  return db;
}

function getDb() {
  return initDb();
}

module.exports = { getDb, initDb, DB_PATH, nowIso, newId };
