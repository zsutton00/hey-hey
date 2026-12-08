-- A CLI acceptance with input disposition NONE means a CLI workflow consumed
-- the input outside the input queue, so no `started` update will ever date it.
-- Such inputs are workflow answers: they enter the conversation when the CLI
-- accepted them. Repairs rows left undated and queued before the platform
-- applied this at acknowledgement time.
UPDATE "messages" AS m
SET "created_at" = d."acknowledged_at",
    "content_updated_at" = d."acknowledged_at",
    "execution_status" = NULL,
    "execution_operation_id" = NULL,
    "execution_cancellation_requested" = FALSE
FROM "agent_operation_dispatches" AS d
WHERE d."operation_id" = m."execution_operation_id"
  AND d."state" = 'ACKNOWLEDGED'
  AND d."acknowledged_at" IS NOT NULL
  AND d."acknowledgement" ->> 'inputDisposition' = 'NONE'
  AND m."execution_status" = 'queued'
  AND m."created_at" IS NULL;
