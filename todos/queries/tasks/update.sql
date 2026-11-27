UPDATE tasks
SET status = :status,
    prompt = :prompt,
    data = :data,
    notes = :notes,
    validation = :validation,
    blockedReason = :blockedReason
WHERE id = :id
RETURNING *;
