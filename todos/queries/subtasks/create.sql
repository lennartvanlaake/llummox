INSERT INTO subtasks (
  id, status, taskId, title, description, schema, kind, input, inputSchema, output,
  attempts, error, "order"
)
VALUES (
  :id, :status, :taskId, :title, :description, :schema, :kind, :input, :inputSchema, :output,
  :attempts, :error, :order
)
RETURNING *;
