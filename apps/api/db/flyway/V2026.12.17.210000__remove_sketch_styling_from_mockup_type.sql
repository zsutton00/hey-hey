-- Mockups always render in the Modern style, so the Mockup type no longer tells
-- agents they get host-owned sketch styling. Each canonical sentence is replaced
-- only where it still appears as written; a project that reworded its own
-- Mockup type keeps its text. Idempotent: the new sentences do not contain the
-- old ones.
CREATE FUNCTION pg_temp.drop_mockup_sketch_wording(value text) RETURNS text
LANGUAGE sql IMMUTABLE AS $function$
  SELECT replace(replace(value,
    $old$The renderer provides the isolated static boundary and host-owned sketch styling; authored content$old$,
    $new$The renderer provides the isolated static boundary and a host-owned base style; authored content$new$),
    $old$host-owned sketch styling and isolation remain in force.$old$,
    $new$the host-owned base style and isolation remain in force.$new$)
$function$;

UPDATE work_item_type_template
SET description = pg_temp.drop_mockup_sketch_wording(description),
    section_definitions = pg_temp.drop_mockup_sketch_wording(section_definitions::text)::jsonb,
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'mockup'
  AND (description <> pg_temp.drop_mockup_sketch_wording(description)
    OR section_definitions::text <> pg_temp.drop_mockup_sketch_wording(section_definitions::text));

UPDATE work_item_type
SET description = pg_temp.drop_mockup_sketch_wording(description),
    section_definitions = pg_temp.drop_mockup_sketch_wording(section_definitions::text)::jsonb,
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'mockup'
  AND (description <> pg_temp.drop_mockup_sketch_wording(description)
    OR section_definitions::text <> pg_temp.drop_mockup_sketch_wording(section_definitions::text));

DROP FUNCTION pg_temp.drop_mockup_sketch_wording(text);
