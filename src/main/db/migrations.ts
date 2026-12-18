/**
 * Forward-only schema migrations. Never edit a released migration — append a new one.
 * Tables use STRICT so SQLite enforces column types.
 */
import type { Migration } from './migrate';

/** project.sqlite inside each project folder. */
export const PROJECT_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'project and edit history',
    sql: `
      CREATE TABLE project (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        settings_json TEXT NOT NULL
      ) STRICT;

      CREATE TABLE edit_history (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        command_json TEXT NOT NULL,
        inverse_json TEXT NOT NULL,
        label TEXT NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('user', 'ai')),
        undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX edit_history_undone ON edit_history (undone, seq);
    `,
  },
  {
    version: 2,
    name: 'media library',
    sql: `
      CREATE TABLE media (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        file_name TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('video', 'audio')),
        status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'missing')),
        info_json TEXT NOT NULL,
        probe_json TEXT NOT NULL,
        recorded_at TEXT,
        imported_at TEXT NOT NULL,
        favourite INTEGER NOT NULL DEFAULT 0 CHECK (favourite IN (0, 1))
      ) STRICT;
      CREATE INDEX media_content_hash ON media (content_hash);

      CREATE TABLE media_tags (
        media_id TEXT NOT NULL REFERENCES media (id) ON DELETE CASCADE,
        tag TEXT NOT NULL,
        PRIMARY KEY (media_id, tag)
      ) STRICT;

      CREATE TABLE collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE collection_items (
        collection_id TEXT NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
        media_id TEXT NOT NULL REFERENCES media (id) ON DELETE CASCADE,
        PRIMARY KEY (collection_id, media_id)
      ) STRICT;

      CREATE TABLE derived_assets (
        media_id TEXT NOT NULL REFERENCES media (id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('thumbnail', 'filmstrip', 'waveform', 'proxy')),
        status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
        file TEXT,
        error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (media_id, kind)
      ) STRICT;
    `,
  },
  {
    version: 3,
    name: 'timeline',
    sql: `
      CREATE TABLE sequences (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        settings_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE tracks (
        id TEXT PRIMARY KEY,
        sequence_id TEXT NOT NULL REFERENCES sequences (id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('video', 'audio')),
        idx INTEGER NOT NULL CHECK (idx >= 0),
        name TEXT NOT NULL,
        locked INTEGER NOT NULL CHECK (locked IN (0, 1)),
        hidden INTEGER NOT NULL CHECK (hidden IN (0, 1)),
        muted INTEGER NOT NULL CHECK (muted IN (0, 1))
      ) STRICT;
      CREATE INDEX tracks_sequence ON tracks (sequence_id);

      CREATE TABLE clips (
        id TEXT PRIMARY KEY,
        track_id TEXT NOT NULL REFERENCES tracks (id) ON DELETE CASCADE,
        media_id TEXT NOT NULL REFERENCES media (id),
        start INTEGER NOT NULL CHECK (start >= 0),
        duration INTEGER NOT NULL CHECK (duration > 0),
        source_in INTEGER NOT NULL CHECK (source_in >= 0),
        link_id TEXT
      ) STRICT;
      CREATE INDEX clips_track ON clips (track_id, start);
      CREATE INDEX clips_media ON clips (media_id);
    `,
  },
  {
    version: 4,
    name: 'timeline markers',
    sql: `
      CREATE TABLE markers (
        id TEXT PRIMARY KEY,
        sequence_id TEXT NOT NULL REFERENCES sequences (id) ON DELETE CASCADE,
        start INTEGER NOT NULL CHECK (start >= 0),
        duration INTEGER NOT NULL CHECK (duration >= 0),
        note TEXT NOT NULL,
        colour TEXT NOT NULL CHECK (colour IN ('amber', 'sky', 'emerald', 'rose', 'violet'))
      ) STRICT;
      CREATE INDEX markers_sequence ON markers (sequence_id, start);
    `,
  },
  {
    version: 5,
    name: 'reference media',
    sql: `
      ALTER TABLE media ADD COLUMN role TEXT NOT NULL DEFAULT 'footage'
        CHECK (role IN ('footage', 'reference'));
    `,
  },
  {
    version: 6,
    name: 'reference analysis',
    sql: `
      -- derived_assets gains the 'analysis' kind; SQLite can't alter a CHECK, so rebuild it.
      CREATE TABLE derived_assets_v6 (
        media_id TEXT NOT NULL REFERENCES media (id) ON DELETE CASCADE,
        kind TEXT NOT NULL
          CHECK (kind IN ('thumbnail', 'filmstrip', 'waveform', 'proxy', 'analysis')),
        status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
        file TEXT,
        error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (media_id, kind)
      ) STRICT;
      INSERT INTO derived_assets_v6 SELECT media_id, kind, status, file, error, updated_at
        FROM derived_assets;
      DROP TABLE derived_assets;
      ALTER TABLE derived_assets_v6 RENAME TO derived_assets;

      CREATE TABLE style_profiles (
        media_id TEXT PRIMARY KEY REFERENCES media (id) ON DELETE CASCADE,
        profile_json TEXT NOT NULL,
        analysed_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 7,
    name: 'beat tracking',
    sql: `
      CREATE TABLE media_rhythms (
        media_id TEXT PRIMARY KEY REFERENCES media (id) ON DELETE CASCADE,
        rhythm_json TEXT NOT NULL,
        analysed_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 8,
    name: 'recipes',
    sql: `
      CREATE TABLE recipes (
        id TEXT PRIMARY KEY,
        recipe_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 9,
    name: 'clip transforms',
    sql: `
      -- NULL = fitted and centred (every clip made before transforms existed).
      ALTER TABLE clips ADD COLUMN transform_json TEXT;
    `,
  },
  {
    version: 10,
    name: 'clip colour',
    sql: `
      -- NULL = ungraded.
      ALTER TABLE clips ADD COLUMN colour_json TEXT;
    `,
  },
  {
    version: 11,
    name: 'clip opacity',
    sql: `
      -- NULL = fully opaque.
      ALTER TABLE clips ADD COLUMN opacity REAL CHECK (opacity IS NULL OR (opacity >= 0 AND opacity <= 1));
    `,
  },
  {
    version: 12,
    name: 'still images',
    rebuildsParent: true,
    sql: `
      -- media.kind gains 'image' (photos, logos, transparent PNGs); the table is rebuilt because
      -- SQLite can't change a CHECK constraint.
      CREATE TABLE media_rebuilt (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        file_name TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('video', 'audio', 'image')),
        status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'missing')),
        info_json TEXT NOT NULL,
        probe_json TEXT NOT NULL,
        recorded_at TEXT,
        imported_at TEXT NOT NULL,
        favourite INTEGER NOT NULL DEFAULT 0 CHECK (favourite IN (0, 1)),
        role TEXT NOT NULL DEFAULT 'footage' CHECK (role IN ('footage', 'reference'))
      ) STRICT;
      INSERT INTO media_rebuilt (id, path, file_name, size_bytes, mtime_ms, content_hash, kind,
        status, info_json, probe_json, recorded_at, imported_at, favourite, role)
      SELECT id, path, file_name, size_bytes, mtime_ms, content_hash, kind,
        status, info_json, probe_json, recorded_at, imported_at, favourite, role FROM media;
      DROP TABLE media;
      ALTER TABLE media_rebuilt RENAME TO media;
      CREATE INDEX media_content_hash ON media (content_hash);
    `,
  },
  {
    version: 13,
    name: 'transitions',
    sql: `
      -- The transition into a clip from the one before it; NULL = a plain cut.
      ALTER TABLE clips ADD COLUMN transition_json TEXT;
    `,
  },
  {
    version: 14,
    name: 'clip speed',
    sql: `
      -- Speed keyframes; NULL = normal speed.
      ALTER TABLE clips ADD COLUMN speed_json TEXT;
    `,
  },
  {
    version: 15,
    name: 'clip effects',
    sql: `
      -- Animated effects (zoom punch, shake, flash, blur in); NULL = none.
      ALTER TABLE clips ADD COLUMN effects_json TEXT;
    `,
  },
  {
    version: 16,
    name: 'clip sound mix',
    sql: `
      -- Gain, fades, level keyframes, EQ, noise reduction and ducking; NULL = as recorded.
      ALTER TABLE clips ADD COLUMN audio_json TEXT;
    `,
  },
  {
    version: 17,
    name: 'noise-reduced sound',
    sql: `
      -- derived_assets gains the 'denoised' kind; SQLite can't alter a CHECK, so rebuild it.
      CREATE TABLE derived_assets_v17 (
        media_id TEXT NOT NULL REFERENCES media (id) ON DELETE CASCADE,
        kind TEXT NOT NULL
          CHECK (kind IN ('thumbnail', 'filmstrip', 'waveform', 'proxy', 'analysis', 'denoised')),
        status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
        file TEXT,
        error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (media_id, kind)
      ) STRICT;
      INSERT INTO derived_assets_v17 SELECT media_id, kind, status, file, error, updated_at
        FROM derived_assets;
      DROP TABLE derived_assets;
      ALTER TABLE derived_assets_v17 RENAME TO derived_assets;
    `,
  },
  {
    version: 18,
    name: 'imported LUTs',
    sql: `
      -- .cube LUTs imported into the project: float32 RGB triples, red changing fastest.
      CREATE TABLE luts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        size INTEGER NOT NULL CHECK (size BETWEEN 2 AND 65),
        data BLOB NOT NULL,
        imported_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 19,
    name: 'text',
    sql: `
      -- Titles and captions: drawn by the app, on a video track (removed with it).
      CREATE TABLE texts (
        id TEXT PRIMARY KEY,
        sequence_id TEXT NOT NULL REFERENCES sequences (id) ON DELETE CASCADE,
        track_id TEXT NOT NULL REFERENCES tracks (id) ON DELETE CASCADE,
        start INTEGER NOT NULL CHECK (start >= 0),
        duration INTEGER NOT NULL CHECK (duration > 0),
        text_json TEXT NOT NULL
      ) STRICT;
      CREATE INDEX texts_sequence ON texts (sequence_id, start);
    `,
  },
  {
    version: 20,
    name: 'person masks',
    sql: `
      -- derived_assets gains the 'mask' kind; SQLite can't alter a CHECK, so rebuild it.
      CREATE TABLE derived_assets_v20 (
        media_id TEXT NOT NULL REFERENCES media (id) ON DELETE CASCADE,
        kind TEXT NOT NULL
          CHECK (kind IN ('thumbnail', 'filmstrip', 'waveform', 'proxy', 'analysis', 'denoised', 'mask')),
        status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
        file TEXT,
        error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (media_id, kind)
      ) STRICT;
      INSERT INTO derived_assets_v20 SELECT media_id, kind, status, file, error, updated_at
        FROM derived_assets;
      DROP TABLE derived_assets;
      ALTER TABLE derived_assets_v20 RENAME TO derived_assets;
    `,
  },
  {
    version: 21,
    name: 'clip person masks',
    sql: `
      -- Text behind a person, silhouettes, mask edges and fixes; NULL = not used.
      ALTER TABLE clips ADD COLUMN person_json TEXT;
    `,
  },
  {
    version: 22,
    name: 'footage analysis',
    sql: `
      -- derived_assets gains the 'shots' kind; SQLite can't alter a CHECK, so rebuild it.
      CREATE TABLE derived_assets_v22 (
        media_id TEXT NOT NULL REFERENCES media (id) ON DELETE CASCADE,
        kind TEXT NOT NULL
          CHECK (kind IN ('thumbnail', 'filmstrip', 'waveform', 'proxy', 'analysis', 'denoised', 'mask', 'shots')),
        status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
        file TEXT,
        error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (media_id, kind)
      ) STRICT;
      INSERT INTO derived_assets_v22 SELECT media_id, kind, status, file, error, updated_at
        FROM derived_assets;
      DROP TABLE derived_assets;
      ALTER TABLE derived_assets_v22 RENAME TO derived_assets;
    `,
  },
  {
    version: 23,
    name: 'footage search',
    sql: `
      -- Notes about moments in clips (analysis, descriptions, transcripts) and their full-text
      -- index (porter stemming: "panning" finds "pan").
      CREATE TABLE footage_notes (
        id INTEGER PRIMARY KEY,
        media_id TEXT NOT NULL REFERENCES media (id) ON DELETE CASCADE,
        source TEXT NOT NULL CHECK (source IN ('shots', 'description', 'transcript')),
        from_frame INTEGER NOT NULL CHECK (from_frame >= 0),
        to_frame INTEGER NOT NULL CHECK (to_frame >= from_frame),
        text TEXT NOT NULL
      ) STRICT;
      CREATE INDEX footage_notes_media ON footage_notes (media_id, source);
      CREATE VIRTUAL TABLE footage_search USING fts5(
        text, content = 'footage_notes', content_rowid = 'id', tokenize = 'porter unicode61'
      );
      CREATE TRIGGER footage_notes_ai AFTER INSERT ON footage_notes BEGIN
        INSERT INTO footage_search (rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TRIGGER footage_notes_ad AFTER DELETE ON footage_notes BEGIN
        INSERT INTO footage_search (footage_search, rowid, text) VALUES ('delete', old.id, old.text);
      END;
      CREATE TRIGGER footage_notes_au AFTER UPDATE ON footage_notes BEGIN
        INSERT INTO footage_search (footage_search, rowid, text) VALUES ('delete', old.id, old.text);
        INSERT INTO footage_search (rowid, text) VALUES (new.id, new.text);
      END;
    `,
  },
  {
    version: 24,
    name: 'transcripts',
    sql: `
      -- derived_assets gains the 'transcript' kind; SQLite can't alter a CHECK, so rebuild it.
      CREATE TABLE derived_assets_v24 (
        media_id TEXT NOT NULL REFERENCES media (id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (
          kind IN ('thumbnail', 'filmstrip', 'waveform', 'proxy', 'analysis', 'denoised', 'mask', 'shots', 'transcript')
        ),
        status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
        file TEXT,
        error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (media_id, kind)
      ) STRICT;
      INSERT INTO derived_assets_v24 SELECT media_id, kind, status, file, error, updated_at
        FROM derived_assets;
      DROP TABLE derived_assets;
      ALTER TABLE derived_assets_v24 RENAME TO derived_assets;
    `,
  },
  {
    version: 25,
    name: 'transcription language',
    sql: `
      -- What each clip is spoken in, for transcription (Taglish = Tagalog and English mixed).
      ALTER TABLE media ADD COLUMN language TEXT NOT NULL DEFAULT 'auto'
        CHECK (language IN ('auto', 'en', 'tl', 'taglish'));
    `,
  },
  {
    version: 26,
    name: 'media display names',
    sql: `
      -- A name shown in the app instead of the file name (the file itself is never renamed).
      ALTER TABLE media ADD COLUMN display_name TEXT
        CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 200);
    `,
  },
];

/** app.sqlite in Electron's userData folder: app-wide state only. */
export const APP_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'recent projects and preferences',
    sql: `
      CREATE TABLE recent_projects (
        path TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        last_opened_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE preferences (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 2,
    name: 'recipe templates',
    sql: `
      CREATE TABLE templates (
        id TEXT PRIMARY KEY,
        recipe_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 3,
    name: 'grade presets',
    sql: `
      CREATE TABLE grade_presets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        colour_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 4,
    name: 'text styles',
    sql: `
      CREATE TABLE text_styles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        style_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 5,
    name: 'assistant decisions',
    sql: `
      -- What the user did with assistant proposals (style memory for later requests).
      CREATE TABLE ai_decisions (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        labels_json TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'rejected')),
        approved INTEGER NOT NULL,
        rejected INTEGER NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
    `,
  },
];
