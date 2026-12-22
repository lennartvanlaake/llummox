UPDATE subtasks
SET status = :status,
    title = :title,
    description = :description,
    schema = :schema,
    kind = :kind,
    input = :input,
    output = :output,
    attempts = :attempts,
    error = :error,
    "order" = :order,
    workspace = :workspace
WHERE id = :id
RETURNING *;
