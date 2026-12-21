CREATE TABLE llm_calls (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sessionId       TEXT,
  phase           TEXT NOT NULL,
  taskId          TEXT,
  subtaskId       TEXT,
  projectId       TEXT,
  model           TEXT,
  messages        TEXT NOT NULL,
  response        TEXT NOT NULL,
  promptTokens    INTEGER,
  completionTokens INTEGER,
  totalTokens     INTEGER,
  durationMs      INTEGER,
  createdAt       INTEGER NOT NULL DEFAULT (unixepoch())
);