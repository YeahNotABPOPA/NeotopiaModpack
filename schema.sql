-- Run once in Cloudflare D1 (Console -> D1 -> your db -> Execute).
-- For a brand-new database this creates the table with nickname as the first column.
-- For an existing database, run the migration block below instead of CREATE TABLE.

CREATE TABLE IF NOT EXISTS accounts (
  nickname TEXT,        -- ник игрока, первым столбцом
  account_key TEXT PRIMARY KEY,  -- refresh/access token key, не дублируется
  access_token TEXT,
  refresh_token TEXT,
  email TEXT,
  uid TEXT,
  level TEXT,
  gems TEXT,
  world TEXT,
  worlds TEXT,        -- JSON array of owned worlds
  created_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_accounts_uid ON accounts(uid);
CREATE INDEX IF NOT EXISTS idx_accounts_email ON accounts(email);
CREATE INDEX IF NOT EXISTS idx_accounts_nickname ON accounts(nickname);

-- Migration for an already existing table (run once, then remove):
-- CREATE TABLE accounts_new (
--   nickname TEXT,
--   account_key TEXT PRIMARY KEY,
--   access_token TEXT,
--   refresh_token TEXT,
--   email TEXT,
--   uid TEXT,
--   level TEXT,
--   gems TEXT,
--   world TEXT,
--   worlds TEXT,
--   created_at INTEGER
-- );
-- INSERT INTO accounts_new (nickname, account_key, access_token, refresh_token, email, uid, level, gems, world, worlds, created_at)
-- SELECT nickname, account_key, access_token, refresh_token, email, uid, level, gems, world, worlds, created_at FROM accounts;
-- DROP TABLE accounts;
-- ALTER TABLE accounts_new RENAME TO accounts;
-- CREATE INDEX IF NOT EXISTS idx_accounts_uid ON accounts(uid);
-- CREATE INDEX IF NOT EXISTS idx_accounts_email ON accounts(email);
-- CREATE INDEX IF NOT EXISTS idx_accounts_nickname ON accounts(nickname);