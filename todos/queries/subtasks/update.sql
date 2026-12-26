UPDATE subtasks
SET status = :status,
    title = :title,
    description = :description,
    schema = :schema,
    kind = :kind,
    input = :input,
    inputSchema = :inputSchema,
    output = :output,
    attempts = :attempts,
    error = :error,
    "order" = :order
WHERE id = :id
RETURNING *;
