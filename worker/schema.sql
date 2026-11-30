-- 성장형 라우팅 에이전트 D1 스키마
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_code TEXT NOT NULL,
  team TEXT NOT NULL,
  instruction TEXT NOT NULL,
  category TEXT,
  difficulty INTEGER,
  band TEXT,
  target TEXT NOT NULL,          -- haiku | sonnet | opus | clone | unable
  clone_id INTEGER,
  source TEXT,                   -- base | cases | policy | explore | forced | clone
  stage INTEGER,
  reason TEXT,
  parent_id INTEGER,             -- 재배정이면 원래 요청 id
  answer TEXT,
  input_tokens INTEGER DEFAULT 0,
  output_tokens INTEGER DEFAULT 0,
  cost_usd REAL DEFAULT 0,
  latency_ms INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_requests_class ON requests(class_code, created_at);

CREATE TABLE IF NOT EXISTS feedback (
  request_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,            -- up | down | escalate
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_code TEXT NOT NULL,
  text TEXT NOT NULL,
  reason TEXT,
  source_request_id INTEGER,
  status TEXT NOT NULL DEFAULT 'proposed', -- proposed | approved | rejected
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS clones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_code TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  model TEXT NOT NULL,           -- sonnet | opus
  instructions TEXT NOT NULL,
  tools TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'proposed', -- proposed | approved | rejected
  source_request_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT
);
