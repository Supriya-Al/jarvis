-- JARVIS supplier conversation engine (Option A)

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  user_command TEXT NOT NULL,
  product TEXT,
  buyer_intent_json TEXT,
  goal TEXT DEFAULT 'quotation',
  status TEXT NOT NULL DEFAULT 'active',
  source_task_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  platform TEXT DEFAULT 'alibaba',
  name TEXT,
  company_name TEXT,
  listing_url TEXT,
  profile_url TEXT,
  rank_score REAL,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  platform_thread_key TEXT,
  chat_url TEXT,
  status TEXT NOT NULL,
  last_supplier_msg_at TEXT,
  last_ai_msg_at TEXT,
  last_watcher_check_at TEXT,
  next_action TEXT,
  progress_json TEXT,
  goal_met INTEGER DEFAULT 0,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (campaign_id) REFERENCES campaigns(id),
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  sender_type TEXT NOT NULL,
  body TEXT NOT NULL,
  body_hash TEXT,
  platform_msg_id TEXT,
  raw_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id)
);

CREATE TABLE IF NOT EXISTS conversation_events (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT,
  processed INTEGER DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id)
);

CREATE TABLE IF NOT EXISTS conversation_queue (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL,
  priority INTEGER DEFAULT 100,
  attempts INTEGER DEFAULT 0,
  max_attempts INTEGER DEFAULT 5,
  scheduled_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  error TEXT,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id)
);

CREATE TABLE IF NOT EXISTS ai_actions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  trigger_event_id TEXT,
  model TEXT,
  input_json TEXT,
  output_json TEXT,
  decision TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id)
);

CREATE INDEX IF NOT EXISTS idx_conversations_status ON conversations(status);
CREATE INDEX IF NOT EXISTS idx_conversations_campaign ON conversations(campaign_id);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_events_unprocessed ON conversation_events(processed, created_at);
CREATE INDEX IF NOT EXISTS idx_conv_queue_pending ON conversation_queue(status, scheduled_at, priority);
