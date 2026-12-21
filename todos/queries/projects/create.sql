INSERT INTO projects (id, name, schema, data, status)
VALUES (:id, :name, :schema, :data, :status)
RETURNING *;