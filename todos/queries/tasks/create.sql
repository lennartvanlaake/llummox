INSERT INTO tasks (id, status, prompt, data, notes, validation, blockedReason)
VALUES (:id, :status, :prompt, :data, :notes, :validation, :blockedReason)
RETURNING *;
