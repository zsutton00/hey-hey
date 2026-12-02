-- Agent Modes can now say where they start: settings.availableIn lists
-- coding_session, discuss, or both. Absent means coding sessions only, so no
-- existing MODE changes behavior. Teach authors the setting in the canonical
-- MODE template only; project-owned MODE type definitions are left alone.
DO $migration$
DECLARE
  settings_addition constant text := 'Set availableIn to where this MODE can start: "coding_session" for coding-session setup, "discuss" for the Discuss dialog as a normal conversation, or both. The list must be unique and non-empty; omitting it keeps the MODE in coding sessions only. It is independent of sessionRole. In Discuss, MODE.md alone guides whether the agent changes code. Coding sessions cannot start from a Feature, so a MODE limited to Features needs "discuss".';
  edit_addition constant text := 'To change where one MODE can start, edit that MODE''s settings.availableIn. Keep every other settings field when editing. Sessions already started keep the MODE version they captured.';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM work_item_type_template WHERE type_key = 'MODE') THEN
    RAISE EXCEPTION 'Cannot add MODE availableIn guidance; canonical MODE template is missing';
  END IF;

  UPDATE work_item_type_template AS mode
  SET section_definitions = (
          SELECT jsonb_agg(
            CASE
              WHEN section->>'key' = 'settings'
                AND position(settings_addition IN COALESCE(section->>'writingStandard', '')) = 0
              THEN jsonb_set(section, '{writingStandard}',
                to_jsonb(concat_ws(' ', NULLIF(section->>'writingStandard', ''), settings_addition)))
              ELSE section
            END
            ORDER BY ordinal)
          FROM jsonb_array_elements(mode.section_definitions) WITH ORDINALITY AS s(section, ordinal)
        ),
        writing_standards = jsonb_set(mode.writing_standards, '{edit}',
          to_jsonb(CASE
            WHEN position(edit_addition IN COALESCE(mode.writing_standards->>'edit', '')) > 0
              THEN mode.writing_standards->>'edit'
            ELSE concat_ws(E'\n\n', NULLIF(mode.writing_standards->>'edit', ''), edit_addition)
          END), true)
  WHERE mode.type_key = 'MODE';
END
$migration$;
