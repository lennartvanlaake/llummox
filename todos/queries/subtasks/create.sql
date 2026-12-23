INSERT INTO subtasks (
  id, status, taskId, title, description, schema, kind, input, output,
  attempts, error, "order", workspace, dataTemplate
)
VALUES (
  :id, :status, :taskId, :title, :description, :schema, :kind, :input, :output,
  :attempts, :error, :order, :workspace, :dataTemplate
)
RETURNING *;
