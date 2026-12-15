DO $migration$
DECLARE
  guidance CONSTANT text := $behavioral_guarantees$## Behavioral guarantees

What effect has the project agreed one participant can rely on another to provide? Imagine two implementations that satisfy the same interface definition. What observable difference would make one fail the agreement? Use that difference to describe the promise. An effect can still matter to the project when code enforces it.

Cite the authoritative interface for exact representation. Include a representation constraint only when the project deliberately guarantees it. A list of current options does not establish that the set is closed.

When assessing a change, identify the previously accepted condition that would cease to be honored or the guaranteed outcome a conforming consumer would lose. A representation change alone does not establish a breach. An unchanged representation does not establish continued fulfillment.$behavioral_guarantees$;
  standards jsonb;
  operation text;
  original text;
BEGIN
  SELECT writing_standards INTO standards
  FROM work_item_type_template
  WHERE type_key = 'CONTRACT'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot teach behavioral guarantees because the canonical Contract template is missing';
  END IF;

  FOREACH operation IN ARRAY ARRAY['create', 'edit'] LOOP
    original := standards->>operation;
    IF NOT starts_with(original, guidance) THEN
      standards := jsonb_set(standards, ARRAY[operation], to_jsonb(guidance || E'\n\n' || original));
    END IF;
  END LOOP;

  UPDATE work_item_type_template
  SET description = $contract_description$A Contract records one durable agreement the project deliberately recognizes between features or other participating entities. It identifies the provider, the interaction it owns, the conditions that trigger its obligation and the observable effect a consumer can rely on. Consumers can rely on that effect without knowing how the provider achieves it.

Code, schemas, tests and current usage can reveal a candidate or demonstrate fulfillment or breach. They cannot establish project intent on their own. Always raise a breach with the user as high priority.

For example, the marketing-start interface defines the accepted request. The project guarantees that accepting it starts the marketing workflow. Draining a queue during startup is an internal detail unless the project deliberately promises an observable outcome at that boundary.$contract_description$,
      writing_standards = standards,
      updated_at = CURRENT_TIMESTAMP
  WHERE type_key = 'CONTRACT';
END
$migration$;
