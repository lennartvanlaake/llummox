UPDATE subtasks
SET status = :toStatus
WHERE taskId = :taskId AND status = :fromStatus;
