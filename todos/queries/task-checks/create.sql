INSERT INTO task_checks (taskId, subtaskId, scope, checkId, passed, details)
VALUES (:taskId, :subtaskId, :scope, :checkId, :passed, :details)
RETURNING *;
