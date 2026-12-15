-- Metric definition cmem-2026/1. A retained local observation is one row.
-- No prompt, title, project, file path, agent identifier, or body is returned.
-- GROUP BY prevents a repeated or imported prompt from multiplying observations.
WITH launch(cmd) AS (
  VALUES ('npx claude-mem@latest 2026'), ('npx claude-mem 2026'), ('claude-mem 2026')
), flags(suffix) AS (
  VALUES (''), (' --no-open'), (' --with-titles'), (' --no-open --with-titles'), (' --with-titles --no-open')
), recap_turn(cmd) AS (
  SELECT cmd || suffix FROM launch CROSS JOIN flags
  UNION ALL VALUES ('/2026'), ('/claude-mem:2026'), ('/2026 --with-titles'), ('/claude-mem:2026 --with-titles'),
    ('$2026'), ('$claude-mem:2026'), ('$2026 --with-titles'), ('$claude-mem:2026 --with-titles'),
    ('/skill:2026'), ('/skill:2026 --with-titles')
), prompt_keys AS (
  SELECT p.session_db_id, p.prompt_number, count(*) AS versions, min(p.id) AS prompt_id,
         max(CASE WHEN typeof(p.created_at_epoch) = 'integer' THEN
           CASE WHEN p.created_at_epoch < 1000000000000 THEN p.created_at_epoch * 1000
                ELSE p.created_at_epoch END END) AS prompt_ms,
         -- Workspace approval can mark an existing hook row; it does not make that row an import.
         max(p.origin_device_id IS NOT NULL OR coalesce(p.native_prompt_id GLOB 'transcript:*',0)) AS external,
         -- MAIN_THREAD_AGENT_ID is the empty string, not a child agent.
         max(trim(coalesce(p.submitted_by_agent_id,'')) <> '') AS prompt_agent
  FROM user_prompts p
  WHERE p.prompt_number > 0 AND p.session_db_id IS NOT NULL
  GROUP BY p.session_db_id, p.prompt_number
), native_rows AS (
  SELECT o.id, o.type, o.memory_session_id, o.prompt_number,
         trim(coalesce(o.agent_id,'')) <> '' OR trim(coalesce(o.agent_type,'')) <> '' AS memory_agent,
         CASE WHEN o.metadata IS NULL OR trim(o.metadata) = '' THEN 0
              WHEN json_valid(o.metadata) THEN json_extract(o.metadata,'$.importSource.kind') IS NOT NULL
              ELSE 1 END AS import_or_unknown,
         CASE WHEN o.created_at_epoch < 1000000000000 THEN o.created_at_epoch * 1000
              ELSE o.created_at_epoch END AS ms
  FROM observations o
  WHERE o.origin_device_id IS NULL AND typeof(o.created_at_epoch) = 'integer'
), admissible AS (
  SELECT o.*, s.id AS sid, s.platform_source, s.content_session_id,
         replace(coalesce(s.cwd,''),char(92),'/') AS folder,
         p.versions, p.prompt_ms, p.external, p.prompt_agent, p.prompt_id
  FROM native_rows o
  LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
  LEFT JOIN prompt_keys p ON p.session_db_id = s.id AND p.prompt_number = o.prompt_number
  WHERE o.ms >= ?1 AND o.ms < ?2
    AND NOT EXISTS (SELECT 1 FROM deleted_memory_sessions dm
                    WHERE dm.memory_session_id = o.memory_session_id)
    AND NOT EXISTS (SELECT 1 FROM deleted_content_sessions dc
                    WHERE dc.platform_source = coalesce(nullif(s.platform_source,''),'claude')
                      AND dc.content_session_id = s.content_session_id
                      -- A delayed observation must not resurrect the turn the owner deleted.
                      AND (dc.deleted_at_epoch_ms IS NULL OR dc.deleted_at_epoch_ms >= o.ms
                           OR p.prompt_ms IS NULL OR dc.deleted_at_epoch_ms >= p.prompt_ms))
    -- An unanchored turn in a mixed-privacy session may be ambiguous. Omit the whole session.
    AND NOT EXISTS (SELECT 1 FROM private_prompt_turns priv WHERE priv.session_db_id = s.id)
), classified AS (
  SELECT *,
    -- Match the system temp directory as a literal path including its final slash.
    -- Characters like % and [ in that directory must never become wildcards.
    ((?3 <> '' AND (instr(folder||'/',?3) = 1 OR (?4 AND instr(lower(folder||'/'),lower(?3)) = 1)))
         OR folder IN ('/tmp','/var/tmp','/private/tmp','/private/var/tmp')
         OR (folder||'/') GLOB '/private/var/folders/*/T/*' OR (folder||'/') GLOB '/var/folders/*/T/*'
         OR folder GLOB '/tmp/*' OR folder GLOB '/private/tmp/*'
         OR folder GLOB '/var/tmp/*' OR folder GLOB '/private/var/tmp/*'
         OR lower(folder||'/') GLOB '?:/users/*/appdata/local/temp/*'
         OR lower(folder||'/') GLOB '?:/windows/temp/*') AS temporary,
    CASE
    WHEN sid IS NULL OR trim(coalesce(content_session_id,'')) = ''
         OR trim(coalesce(memory_session_id,'')) = '' THEN 'unmatched'
    WHEN content_session_id GLOB 'manual-content-*' OR platform_source IN ('manual','mac-manual') THEN 'manual'
    WHEN import_or_unknown OR (length(content_session_id)=72 AND content_session_id GLOB 'history-*')
         THEN 'imported'
    WHEN type IS NULL OR type NOT IN ('discovery','change','feature','decision','bugfix','refactor') THEN 'other'
    WHEN versions > 1 THEN 'ambiguous'
    WHEN versions IS NULL OR external OR prompt_ms IS NULL OR prompt_ms < ?1 OR prompt_ms > ms THEN 'unlinked'
    -- Normal hooks can observe the renderer itself. Check only the uniquely linked turn
    -- inside SQLite. Never return its text, or exclude later work in that session.
    WHEN EXISTS (
      SELECT 1 FROM user_prompts p WHERE p.id = admissible.prompt_id
        AND (trim(p.prompt_text, ' '||char(9)||char(10)||char(13)) IN (SELECT cmd FROM recap_turn)
          OR trim(p.prompt_text) GLOB '[[]$2026](*/2026/SKILL.md)'
          OR trim(p.prompt_text) GLOB '[[]$claude-mem:2026](*/2026/SKILL.md)')
    ) THEN 'recap'
    ELSE 'included' END AS bucket
  FROM admissible
)
SELECT id, ms, bucket,
  CASE WHEN bucket = 'included' THEN temporary END AS temporary,
  CASE WHEN bucket = 'included' THEN sid END AS sid,
  CASE WHEN bucket = 'included' AND length(platform_source) <= 40
       THEN lower(trim(platform_source)) END AS source,
  CASE WHEN bucket = 'included' THEN prompt_number END AS turn,
  CASE WHEN bucket = 'included' THEN type END AS kind,
  CASE WHEN bucket = 'included' THEN memory_agent END AS memory_agent,
  CASE WHEN bucket = 'included' THEN prompt_agent END AS prompt_agent
FROM classified
ORDER BY ms, id
