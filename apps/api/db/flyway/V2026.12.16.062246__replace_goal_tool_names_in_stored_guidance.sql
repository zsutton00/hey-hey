-- Agents now add work to a goal with create_edge (type TRACKS) and remove it
-- with delete_edge. Project-owned type definitions can still name the removed
-- goal tools; rewrite only those mentions and keep every other customization.
CREATE FUNCTION pg_temp.replace_goal_tool_names(value text) RETURNS text
LANGUAGE sql IMMUTABLE AS $function$
  SELECT replace(replace(replace(replace(value,
    '(`attach_to_goal`)', '(`create_edge` with type TRACKS)'),
    '`attach_to_goal`', '`create_edge` with type TRACKS'),
    'attach_to_goal', 'create_edge with type TRACKS'),
    'detach_from_goal', 'delete_edge')
$function$;

UPDATE work_item_type
SET description = pg_temp.replace_goal_tool_names(description),
    section_definitions = pg_temp.replace_goal_tool_names(section_definitions::text)::jsonb,
    writing_standards = pg_temp.replace_goal_tool_names(writing_standards::text)::jsonb,
    session_role_guidance = pg_temp.replace_goal_tool_names(session_role_guidance::text)::jsonb,
    maintenance_guidance = pg_temp.replace_goal_tool_names(maintenance_guidance),
    updated_at = CURRENT_TIMESTAMP
WHERE concat_ws(' ', description, section_definitions::text, writing_standards::text,
    session_role_guidance::text, maintenance_guidance) ~ 'attach_to_goal|detach_from_goal';

DROP FUNCTION pg_temp.replace_goal_tool_names(text);
