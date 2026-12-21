UPDATE projects
SET name = :name,
    schema = :schema,
    data = :data,
    status = :status
WHERE id = :id
RETURNING *;