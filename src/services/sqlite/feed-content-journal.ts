import type { Database } from 'bun:sqlite';

// Every change retains its position, operation, revision and stable reference.
// Replay materializes the current authorized head. No payload, path,
// filename, evidence text or bytes are copied into the replay journal.
export function installFeedContentJournal(db: Database): void {
  if (db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_content_asset_reviewer'").get()) return;
  installContentTables(db);
  db.exec(`CREATE TRIGGER IF NOT EXISTS work_feed_content_asset_reviewer AFTER UPDATE OF reviewer ON work_feed_delivery_reviews
    BEGIN
      INSERT INTO work_feed_content_journal(kind,key) VALUES('feed-asset',NEW.asset);
    END;`);
}

function installContentTables(db: Database): void {
  if (db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_content_epoch'").get()) return;
  db.transaction(() => {
    if (db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_content_epoch'").get()) return;
    db.exec(`CREATE TABLE work_feed_content_epoch (id TEXT NOT NULL);
      INSERT INTO work_feed_content_epoch VALUES(lower(hex(randomblob(16))));
      CREATE TABLE work_feed_content_journal (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,key TEXT NOT NULL,reader TEXT NOT NULL DEFAULT '',
        operation TEXT NOT NULL DEFAULT 'recheck',revision TEXT,source_id INTEGER);
      CREATE TRIGGER work_feed_content_retain AFTER INSERT ON work_feed_content_journal
        WHEN NEW.seq>65536 BEGIN DELETE FROM work_feed_content_journal WHERE seq=NEW.seq-65536; END;
      CREATE INDEX work_feed_asset_time ON work_feed_asset_turns(event_at,request);
      CREATE INDEX work_feed_content_replay ON work_feed_content_journal(kind,reader,seq);
      CREATE TABLE work_feed_disclosures (principal TEXT NOT NULL,key TEXT NOT NULL,
        PRIMARY KEY(principal,key)) WITHOUT ROWID;
      CREATE TABLE work_feed_dependencies (source TEXT NOT NULL,ref TEXT NOT NULL,kind TEXT NOT NULL,key TEXT NOT NULL,
        source_id INTEGER NOT NULL,PRIMARY KEY(source,ref,kind,key,source_id)) WITHOUT ROWID;
      CREATE INDEX work_feed_dependencies_of ON work_feed_dependencies(kind,key,source_id);
      CREATE TABLE work_feed_seen_targets (key TEXT PRIMARY KEY,reader TEXT NOT NULL,entry TEXT NOT NULL) WITHOUT ROWID;
      CREATE INDEX work_feed_approval_targets ON work_feed_requests(approval_asset,key) WHERE approval_asset IS NOT NULL;
      CREATE VIEW work_feed_content_signal(kind,key,operation,revision) AS SELECT NULL,NULL,NULL,NULL WHERE 0;
      CREATE TRIGGER work_feed_content_emit INSTEAD OF INSERT ON work_feed_content_signal BEGIN
        INSERT INTO work_feed_content_journal(kind,key,revision,operation,source_id)
          WITH RECURSIVE affected(kind,key) AS (
            SELECT NEW.kind,NEW.key UNION
            SELECT d.kind,d.key FROM affected a JOIN work_feed_dependencies d ON d.source=a.kind AND d.ref=a.key)
          SELECT a.kind,a.key,coalesce(h.revision,CASE WHEN a.kind=NEW.kind AND a.key=NEW.key THEN NEW.revision END,
            CASE WHEN a.kind='feed-asset' THEN '1' END),
            CASE WHEN a.kind=NEW.kind AND a.key=NEW.key THEN coalesce(NEW.operation,'recheck') ELSE 'recheck' END,h.source_id FROM affected a
          LEFT JOIN work_feed_heads h ON a.kind=h.kind AND a.key=h.key
          WHERE a.kind IN ('feed-entry','feed-asset','feed-definition') AND a.key IS NOT NULL;
      END;`);

    // Entries may pin an older group or progress revision. Keep its reverse
    // links as long as the accepted candidate exists, including if the current
    // group has different members. Zero identifies links from a current head.
    db.exec(`CREATE VIEW work_feed_content_project(kind,key,v,source_id) AS SELECT NULL,NULL,NULL,NULL WHERE 0;
      CREATE TRIGGER work_feed_content_project_head INSTEAD OF INSERT ON work_feed_content_project BEGIN
        INSERT INTO work_feed_dependencies
          SELECT CASE j.value->>'$.kind' WHEN 'asset' THEN 'feed-asset' WHEN 'rule' THEN 'work-state'
            ELSE j.value->>'$.kind' END,
            coalesce(j.value->>'$.row',j.value->>'$.conversation',j.value->>'$.key'),NEW.kind,NEW.key,NEW.source_id
          FROM json_tree(NEW.v) j WHERE j.type='object' AND
            j.value->>'$.kind' IN ('asset','rule','group','progress','session','observation','prompt','summary','work-state')
            AND coalesce(j.value->>'$.row',j.value->>'$.conversation',j.value->>'$.key') IS NOT NULL
          ON CONFLICT DO NOTHING;
        INSERT INTO work_feed_dependencies SELECT 'rule-id',j.value->>'$.key',NEW.kind,NEW.key,NEW.source_id FROM json_tree(NEW.v) j
          WHERE j.type='object' AND j.value->>'$.kind'='rule' AND j.value->>'$.key' IS NOT NULL ON CONFLICT DO NOTHING;
        INSERT INTO work_feed_dependencies SELECT 'feed-asset',value,NEW.kind,NEW.key,NEW.source_id FROM json_each(NEW.v,'$.assetIds')
          WHERE type='text' ON CONFLICT DO NOTHING;
        INSERT INTO work_feed_dependencies SELECT 'feed-definition',value,NEW.kind,NEW.key,NEW.source_id FROM json_each(NEW.v,'$.scopes.instructionIds')
          WHERE type='text' ON CONFLICT DO NOTHING;
        INSERT INTO work_feed_dependencies SELECT 'feed-definition',value->>'$.id',NEW.kind,NEW.key,NEW.source_id FROM json_each(NEW.v,'$.definitionGrants')
          WHERE type='object' ON CONFLICT DO NOTHING;
        INSERT INTO work_feed_dependencies SELECT 'group',NEW.key,NEW.kind,NEW.key,NEW.source_id WHERE NEW.kind='progress' ON CONFLICT DO NOTHING;
        INSERT INTO work_feed_dependencies SELECT 'session',j.value,NEW.kind,NEW.key,NEW.source_id FROM json_tree(NEW.v) j
          WHERE NEW.kind IN ('group','progress') AND j.type='text' AND j.value LIKE '["conversation",%' ON CONFLICT DO NOTHING;
        INSERT INTO work_feed_dependencies SELECT 'session',j.key,NEW.kind,NEW.key,NEW.source_id FROM json_each(NEW.v,'$.suggestions') j
          WHERE NEW.kind='group' AND j.key LIKE '["conversation",%' ON CONFLICT DO NOTHING;
      END;
      INSERT INTO work_feed_content_project SELECT h.kind,h.key,json_extract(e.fields,'$.payload'),0 FROM work_feed_heads h
        JOIN work_state_entries e ON e.id=h.source_id WHERE h.deleted=0 AND h.kind IN ('feed-entry','feed-asset','feed-definition');
      INSERT INTO work_feed_content_project SELECT c.kind,c.key,json_extract(e.fields,'$.payload'),c.source_id FROM work_feed_candidates c
        JOIN work_state_entries e ON e.id=c.source_id WHERE c.kind IN ('group','progress') AND json_extract(e.fields,'$.deleted')=0;
      CREATE TRIGGER work_feed_content_candidate_add AFTER INSERT ON work_feed_candidates WHEN NEW.kind IN ('group','progress') BEGIN
        INSERT INTO work_feed_content_project SELECT NEW.kind,NEW.key,json_extract(fields,'$.payload'),NEW.source_id FROM work_state_entries
          WHERE id=NEW.source_id AND json_extract(fields,'$.deleted')=0;
      END;
      CREATE TRIGGER work_feed_content_candidate_remove AFTER DELETE ON work_feed_candidates WHEN OLD.kind IN ('group','progress') BEGIN
        DELETE FROM work_feed_dependencies WHERE kind=OLD.kind AND key=OLD.key AND source_id=OLD.source_id;
      END;
      INSERT INTO work_feed_seen_targets SELECT h.key,h.owner,json_extract(e.fields,'$.payload')->>'$.entryId' FROM work_feed_heads h
        JOIN work_state_entries e ON e.id=h.source_id WHERE h.kind='feed-seen' AND h.deleted=0;`);
    const seen = (row:string) => `INSERT INTO work_feed_content_journal(kind,key,reader,revision)
      SELECT 'feed-entry',entry,reader,${row}.revision FROM work_feed_seen_targets WHERE key=${row}.key AND ${row}.kind='feed-seen';`;
    const addHead = `
        INSERT INTO work_feed_content_project SELECT NEW.kind,NEW.key,json_extract(fields,'$.payload'),0 FROM work_state_entries
          WHERE id=NEW.source_id AND NEW.deleted=0 AND NEW.kind IN ('feed-entry','feed-asset','feed-definition');
        INSERT INTO work_feed_seen_targets SELECT NEW.key,NEW.owner,json_extract(fields,'$.payload')->>'$.entryId' FROM work_state_entries
          WHERE id=NEW.source_id AND NEW.kind='feed-seen' AND NEW.deleted=0;
        ${seen('NEW')}
        INSERT INTO work_feed_content_signal VALUES(NEW.kind,NEW.key,CASE WHEN NEW.deleted THEN 'remove' ELSE 'upsert' END,NEW.revision);`;
    const removeDependencies = `
        ${seen('OLD')}
        DELETE FROM work_feed_seen_targets WHERE OLD.kind='feed-seen' AND key=OLD.key;
        DELETE FROM work_feed_dependencies WHERE kind=OLD.kind AND key=OLD.key AND source_id=0;
        `;
    db.exec(`CREATE TRIGGER work_feed_content_head_add AFTER INSERT ON work_feed_heads BEGIN ${addHead} END;
      CREATE TRIGGER work_feed_content_head_edit AFTER UPDATE ON work_feed_heads BEGIN ${removeDependencies} ${addHead} END;
      CREATE TRIGGER work_feed_content_head_remove AFTER DELETE ON work_feed_heads BEGIN ${removeDependencies}
        INSERT INTO work_feed_content_signal VALUES(OLD.kind,OLD.key,'remove',OLD.revision);
      END;`);

    const signal = (kind:string, selection:string) =>
      `INSERT INTO work_feed_content_signal(kind,key) SELECT '${kind}',${selection};`;
    const library = (where:string) => signal('feed-asset',`asset_id FROM library_source_refs WHERE asset_id IS NOT NULL AND ${where}`);
    const triggers = (table:string, change:(row:string)=>string, updateColumns?:string, when = '') => {
      for (const [name,event,rows] of [['add','INSERT',['NEW']],['edit','UPDATE'+(updateColumns ? ' OF '+updateColumns : ''),['OLD','NEW']],
        ['remove','DELETE',['OLD']]] as const) {
        db.exec(`CREATE TRIGGER work_feed_content_${table}_${name} AFTER ${event} ON ${table} ${when ? 'WHEN '+when.replaceAll('ROW.',rows[0]+'.') : ''}
          BEGIN ${rows.map(change).join('\n')} END;`);
      }
    };
    triggers('work_feed_delivery_reviews',r => signal('feed-entry',`key FROM work_feed_requests WHERE approval_asset=${r}.asset`),'reviewer');
    triggers('work_feed_asset_turns',r => `INSERT INTO work_feed_content_signal(kind,key)
      SELECT 'feed-asset',key FROM work_feed_asset_turns WHERE request=${r}.request AND key<>${r}.key
        AND (slot=${r}.slot OR name_digest=${r}.name_digest);`);
    triggers('library_source_refs',r => signal('feed-asset',`${r}.asset_id WHERE ${r}.asset_id IS NOT NULL`));
    triggers('library_output_details',r => library('deliverable_id='+r+'.deliverable_id'));
    triggers('media_attachments',r => library('attachment_id='+r+'.id'),'state,recipe,origin,upload_state,failure_code');
    triggers('observation_media_links',r => library('attachment_id='+r+'.attachment_id'));
    triggers('media_event_refs',r => library('attachment_id='+r+'.attachment_id'));
    triggers('media_events',r => library(`attachment_id IN (SELECT attachment_id FROM media_event_refs WHERE event_key=${r}.event_key)`),
      'state,library_prompt_id,session_db_id');
    triggers('deliverables',r => library('deliverable_id='+r+'.id'),
      'title,kind,source_path,sha256,project,agent_id,unavailable_reason,occurred_at_epoch,content_session_id,platform_source');

    // Replica row numbers differ. A source signal uses its origin row number
    // (a native source uses id). Same-number references on another origin may
    // be rechecked, but can only disclose a currently authorized record.
    const rowKey = (r:string) => `CAST(coalesce(${r}.origin_local_id,${r}.id) AS TEXT)`;
    const mediaFor = (ids:string) => library(`attachment_id IN (
      SELECT attachment_id FROM observation_media_links WHERE observation_id IN (${ids}))`);
    const forSession = (ids:string) => {
      const sessions = `SELECT * FROM sdk_sessions WHERE id IN (${ids})`;
      const obs = `SELECT o.* FROM observations o JOIN (${sessions}) s ON s.memory_session_id=o.memory_session_id`;
      return signal('session',`json_array('conversation',platform_source,content_session_id) FROM (${sessions})`) +
        signal('prompt',`${rowKey('p')} FROM user_prompts p WHERE session_db_id IN (${ids})`) +
        signal('observation',`${rowKey('o')} FROM (${obs}) o`) +
        signal('summary',`${rowKey('r')} FROM session_summaries r JOIN (${sessions}) s ON s.memory_session_id=r.memory_session_id`) +
        library(`deliverable_id IN (SELECT d.id FROM deliverables d JOIN (${sessions}) s
          ON d.content_session_id=s.content_session_id AND d.platform_source=s.platform_source)`) +
        mediaFor(`SELECT id FROM (${obs})`) +
        library(`attachment_id IN (SELECT m.attachment_id FROM media_event_refs m JOIN media_events e ON e.event_key=m.event_key
          WHERE e.session_db_id IN (${ids}))`);
    };
    triggers('observations',r => signal('observation',rowKey(r))+mediaFor('SELECT '+r+'.id'),
      'project,title,subtitle,narrative,created_at_epoch,memory_session_id,prompt_number,origin_local_id,origin_device_id,agent_id');
    triggers('session_summaries',r => signal('summary',rowKey(r)),
      'project,request,completed,next_steps,created_at_epoch,memory_session_id,prompt_number,origin_local_id,origin_device_id');
    const promptChanges = (r:string) => signal('prompt',rowKey(r)) + forSession('SELECT '+r+'.session_db_id');
    // Most new public prompts change only their own source and the Library
    // boundary for files at or after this turn. Do not walk earlier turns.
    db.exec(`CREATE TRIGGER work_feed_content_prompt_add AFTER INSERT ON user_prompts BEGIN
        ${signal('prompt',rowKey('NEW'))}
        ${library(`deliverable_id IN (SELECT d.id FROM sdk_sessions s JOIN deliverables d ON
          d.content_session_id=s.content_session_id AND d.platform_source=s.platform_source
          WHERE s.id=NEW.session_db_id AND d.occurred_at_epoch>=NEW.created_at_epoch)`)}
        ${signal('feed-asset',`t.key FROM work_feed_asset_turns t INDEXED BY work_feed_asset_time CROSS JOIN user_prompts p ON
          t.request=json_object('device',coalesce(p.origin_device_id,(SELECT device_id FROM library_local_identity)),
          'kind','prompt','row',CAST(coalesce(p.origin_local_id,p.id) AS TEXT)) WHERE p.session_db_id=NEW.session_db_id
          AND t.event_at>=NEW.created_at_epoch`)}
      END;
      CREATE TRIGGER work_feed_content_prompt_grant AFTER INSERT ON user_prompts
        WHEN NEW.workspace_sync_account IS NOT NULL OR NEW.native_prompt_id GLOB 'transcript:*'
        BEGIN ${forSession('SELECT NEW.session_db_id')} END;
      CREATE TRIGGER work_feed_content_prompt_edit AFTER UPDATE OF prompt_text,prompt_number,created_at_epoch,session_db_id,
        native_prompt_id,workspace_sync_account,origin_local_id,origin_device_id,sync_rev ON user_prompts BEGIN
        ${promptChanges('OLD')} ${promptChanges('NEW')} END;
      CREATE TRIGGER work_feed_content_prompt_remove BEFORE DELETE ON user_prompts BEGIN ${promptChanges('OLD')} END;`);
    triggers('work_state_entries',r => signal('work-state',rowKey(r))+
      signal('rule-id',`json_extract(${r}.fields,'$.rule_id') WHERE ${r}.list_name='my-rules' AND json_valid(${r}.fields)`),
      'fields,list_name,project,created_at_epoch,origin_local_id,origin_device_id,sync_rev', "ROW.list_name NOT GLOB '__my_work_v1:*'");
    triggers('private_prompt_turns',r => forSession('SELECT '+r+'.session_db_id'));
    triggers('library_erased_turns',r => forSession('SELECT '+r+'.session_db_id'));
    triggers('deleted_content_sessions',r => forSession(`SELECT id FROM sdk_sessions WHERE platform_source=${r}.platform_source AND content_session_id=${r}.content_session_id`) +
      library(`deliverable_id IN (SELECT id FROM deliverables WHERE platform_source=${r}.platform_source AND content_session_id=${r}.content_session_id)`));
    triggers('deleted_memory_sessions',r => forSession(`SELECT id FROM sdk_sessions WHERE memory_session_id=${r}.memory_session_id`));
    // Before deletion the session's children and conversation identity still exist.
    db.exec(`CREATE TRIGGER work_feed_content_session_remove BEFORE DELETE ON sdk_sessions BEGIN ${forSession('SELECT OLD.id')} END;
      CREATE TRIGGER work_feed_content_session_add AFTER INSERT ON sdk_sessions BEGIN ${forSession('SELECT NEW.id')} END;
      CREATE TRIGGER work_feed_content_session_edit BEFORE UPDATE OF project,cwd,user_prompt,custom_title,status,started_at_epoch,
        platform_source,content_session_id,memory_session_id ON sdk_sessions BEGIN ${forSession('SELECT OLD.id')} END;
      CREATE TRIGGER work_feed_content_session_edited AFTER UPDATE OF project,cwd,user_prompt,custom_title,status,started_at_epoch,
        platform_source,content_session_id,memory_session_id ON sdk_sessions BEGIN ${forSession('SELECT NEW.id')} END;`);
  }).immediate();
}
