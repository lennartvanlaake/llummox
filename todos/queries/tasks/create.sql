INSERT INTO tasks (id, status, prompt, data, notes, validation, blockedReason, projectId)
VALUES (:id, :status, :prompt, :data, :notes, :validation, :blockedReason, :projectId)
RETURNING *;
