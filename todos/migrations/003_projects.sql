CREATE TABLE projects (
  id        TEXT PRIMARY KEY NOT NULL,
  name      TEXT NOT NULL,
  schema    TEXT,
  data      TEXT DEFAULT '{}',
  status    TEXT NOT NULL DEFAULT 'active',
  createdAt INTEGER NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE tasks ADD COLUMN projectId TEXT REFERENCES projects(id);
CREATE INDEX tasks_projectId ON tasks (projectId);

CREATE TRIGGER projects_after_insert
AFTER INSERT ON projects
BEGIN
  INSERT INTO task_events (taskId, type) VALUES (NEW.id, 'project.created');
END;

CREATE TRIGGER projects_after_update
AFTER UPDATE ON projects
BEGIN
  INSERT INTO task_events (taskId, type) VALUES (NEW.id, 'project.updated');
END;

CREATE TRIGGER projects_after_delete
AFTER DELETE ON projects
BEGIN
  INSERT INTO task_events (taskId, type) VALUES (OLD.id, 'project.deleted');
END;