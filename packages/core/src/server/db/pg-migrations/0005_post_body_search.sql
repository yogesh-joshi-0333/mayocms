-- Post body search (scan of 2026-12-24): the text of a post's content blocks (every "text" string, as SQLite's FTS
-- table holds it), worked out when searching. Never fails: bad JSON gives '' so one broken post cannot break search.
CREATE OR REPLACE FUNCTION "mayo_blocks_text"(blocks text) RETURNS text AS $$
BEGIN
  RETURN coalesce(
    (SELECT string_agg(v #>> '{}', ' ') FROM jsonb_path_query(blocks::jsonb, 'strict $.**.text', '{}', true) AS v
     WHERE jsonb_typeof(v) = 'string'),
    ''
  );
EXCEPTION WHEN others THEN
  RETURN '';
END;
$$ LANGUAGE plpgsql IMMUTABLE;
