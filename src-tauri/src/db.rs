use crate::models::{Asset, AssetStatus, BoardManifest, MediaKind};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;

/// The indexed revision of an original, without its waveform or sidecars.
#[derive(PartialEq)]
pub(crate) struct SourceRevision {
    pub rel_path: String,
    pub kind: MediaKind,
    pub size_bytes: u64,
    pub mtime_ms: i64,
}

pub struct IndexDb {
    conn: Mutex<Connection>,
}

impl IndexDb {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        let conn =
            Connection::open(db_path).map_err(|e| format!("failed to open sqlite index: {e}"))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS assets (
                id TEXT PRIMARY KEY,
                rel_path TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                media_kind TEXT NOT NULL,
                status TEXT NOT NULL,
                width INTEGER,
                height INTEGER,
                duration_ms INTEGER,
                fps REAL,
                size_bytes INTEGER NOT NULL,
                mtime_ms INTEGER NOT NULL,
                thumb_file TEXT,
                audio_file TEXT,
                waveform_json TEXT,
                canvas_x REAL NOT NULL DEFAULT 0.0,
                canvas_y REAL NOT NULL DEFAULT 0.0,
                picked INTEGER NOT NULL DEFAULT 0,
                reference_rejected INTEGER NOT NULL DEFAULT 0,
                tags_json TEXT NOT NULL DEFAULT '{}',
                note TEXT NOT NULL DEFAULT '',
                srt_text TEXT,
                error TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_assets_rel_path ON assets(rel_path);
            CREATE INDEX IF NOT EXISTS idx_assets_status ON assets(status);
            CREATE INDEX IF NOT EXISTS idx_assets_picked ON assets(picked);
            ",
        )
        .map_err(|e| format!("failed to initialize sqlite schema: {e}"))?;

        // Lightweight migration for existing v0 index.db files
        let _ = conn.execute("ALTER TABLE assets ADD COLUMN audio_file TEXT", []);
        let _ = conn.execute("ALTER TABLE assets ADD COLUMN waveform_json TEXT", []);
        let _ = conn.execute("ALTER TABLE assets ADD COLUMN srt_text TEXT", []);
        for (column, definition) in [
            ("reference_rejected", "INTEGER NOT NULL DEFAULT 0"),
            ("tags_json", "TEXT NOT NULL DEFAULT '{}'"),
        ] {
            let present: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM pragma_table_info('assets') WHERE name = ?1)",
                    [column],
                    |row| row.get(0),
                )
                .map_err(|e| format!("inspect {column}: {e}"))?;
            if !present {
                conn.execute(
                    &format!("ALTER TABLE assets ADD COLUMN {column} {definition}"),
                    [],
                )
                .map_err(|e| format!("add {column}: {e}"))?;
            }
        }

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn upsert_discovered(&self, asset: &Asset) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let waveform_json = asset
            .waveform
            .as_ref()
            .and_then(|w| serde_json::to_string(w).ok());
        conn.execute(
            "
            INSERT INTO assets (
                id, rel_path, name, media_kind, status,
                width, height, duration_ms, fps,
                size_bytes, mtime_ms, thumb_file, audio_file, waveform_json,
                canvas_x, canvas_y, picked, note, srt_text, error, reference_rejected, tags_json
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9,
                ?10, ?11, ?12, ?13, ?14,
                ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22
            )
            ON CONFLICT(id) DO UPDATE SET
                rel_path = excluded.rel_path,
                name = excluded.name,
                media_kind = excluded.media_kind,
                status = excluded.status,
                size_bytes = excluded.size_bytes,
                mtime_ms = excluded.mtime_ms,
                width = excluded.width,
                height = excluded.height,
                duration_ms = excluded.duration_ms,
                fps = excluded.fps,
                thumb_file = excluded.thumb_file,
                audio_file = excluded.audio_file,
                waveform_json = excluded.waveform_json,
                canvas_x = excluded.canvas_x,
                canvas_y = excluded.canvas_y,
                picked = excluded.picked,
                reference_rejected = excluded.reference_rejected,
                tags_json = excluded.tags_json,
                note = excluded.note,
                srt_text = excluded.srt_text,
                error = excluded.error
            ",
            params![
                asset.id,
                asset.rel_path,
                asset.name,
                asset.media_kind.as_str(),
                asset.status.as_str(),
                asset.width,
                asset.height,
                asset.duration_ms.map(|v| v as i64),
                asset.fps,
                asset.size_bytes as i64,
                asset.mtime_ms,
                asset.thumb_file,
                asset.audio_file,
                waveform_json,
                asset.canvas_x,
                asset.canvas_y,
                if asset.picked { 1 } else { 0 },
                asset.note,
                asset.srt_text,
                asset.error,
                asset.reference_rejected,
                serde_json::to_string(&asset.tags).map_err(|e| e.to_string())?,
            ],
        )
        .map_err(|e| format!("sqlite upsert failed: {e}"))?;
        Ok(())
    }

    // Only the job for the currently indexed revision can publish results.
    pub fn update_ready(
        &self,
        asset: &Asset,
        probe: &crate::media::ProbeInfo,
        thumb_file: Option<&str>,
        audio_file: Option<&str>,
        waveform: Option<&[f32]>,
    ) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let wf_json = waveform.and_then(|w| serde_json::to_string(w).ok());
        let changed = conn
            .execute(
                "
            UPDATE assets
            SET width = ?2,
                height = ?3,
                duration_ms = ?4,
                fps = ?5,
                thumb_file = ?6,
                audio_file = ?7,
                waveform_json = ?8,
                status = 'ready',
                error = NULL
            WHERE id = ?1 AND mtime_ms = ?9 AND size_bytes = ?10
            ",
                params![
                    asset.id,
                    probe.width,
                    probe.height,
                    probe.duration_ms.map(|v| v as i64),
                    probe.fps,
                    thumb_file,
                    audio_file,
                    wf_json,
                    asset.mtime_ms,
                    asset.size_bytes,
                ],
            )
            .map_err(|e| format!("sqlite update_ready failed: {e}"))?;
        if changed == 0 {
            return Ok(None);
        }
        Self::get_asset_locked(&conn, &asset.id)
    }

    pub fn update_error(&self, asset: &Asset, err: &str) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changed = conn.execute(
            "
            UPDATE assets
            SET status = CASE WHEN thumb_file IS NOT NULL OR audio_file IS NOT NULL THEN 'thumb_ready' ELSE 'error' END,
                error = ?2
            WHERE id = ?1 AND mtime_ms = ?3 AND size_bytes = ?4
            ",
            params![asset.id, err, asset.mtime_ms, asset.size_bytes],
        )
        .map_err(|e| format!("sqlite update_error failed: {e}"))?;
        if changed == 0 {
            return Ok(None);
        }
        Self::get_asset_locked(&conn, &asset.id)
    }

    pub fn update_position(&self, id: &str, x: f64, y: f64) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE assets SET canvas_x = ?2, canvas_y = ?3 WHERE id = ?1",
            params![id, x, y],
        )
        .map_err(|e| format!("sqlite update_position failed: {e}"))?;
        Self::get_asset_locked(&conn, id)
    }

    pub fn update_srt(&self, id: &str, srt_text: Option<&str>) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE assets SET srt_text = ?2 WHERE id = ?1",
            params![id, srt_text],
        )
        .map_err(|e| format!("sqlite update srt_text failed: {e}"))?;
        Self::get_asset_locked(&conn, id)
    }

    pub fn update_editorial(
        &self,
        id: &str,
        picked: Option<bool>,
        note: Option<&str>,
    ) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(p) = picked {
            conn.execute(
                "UPDATE assets SET picked = ?2 WHERE id = ?1",
                params![id, if p { 1 } else { 0 }],
            )
            .map_err(|e| format!("sqlite update picked failed: {e}"))?;
        }
        if let Some(n) = note {
            conn.execute("UPDATE assets SET note = ?2 WHERE id = ?1", params![id, n])
                .map_err(|e| format!("sqlite update note failed: {e}"))?;
        }
        Self::get_asset_locked(&conn, id)
    }

    // Avoid loading waveforms, subtitles and notes on every cut change.
    pub(crate) fn source_revision(&self, id: &str) -> Option<SourceRevision> {
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT rel_path, media_kind, size_bytes, mtime_ms FROM assets WHERE id = ?1",
            )
            .ok()?;
        stmt.query_row([id], |row| {
            Ok(SourceRevision {
                rel_path: row.get(0)?,
                kind: MediaKind::from_str(&row.get::<_, String>(1)?),
                size_bytes: row.get(2)?,
                mtime_ms: row.get(3)?,
            })
        })
        .ok()
    }

    pub fn get_asset(&self, id: &str) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        Self::get_asset_locked(&conn, id)
    }

    pub fn set_image_metadata(&self, asset: &Asset) -> Result<Asset, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE assets SET reference_rejected = ?2, tags_json = ?3 WHERE id = ?1",
            params![
                asset.id,
                asset.reference_rejected,
                serde_json::to_string(&asset.tags).map_err(|e| e.to_string())?,
            ],
        )
        .map_err(|e| format!("update image metadata: {e}"))?;
        Self::get_asset_locked(&conn, &asset.id)?.ok_or_else(|| "asset not found".to_string())
    }

    pub fn sync_from_manifest(&self, manifest: &BoardManifest) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("sqlite tx start failed: {e}"))?;
        // An external editor may have removed an entry entirely.
        tx.execute(
            "UPDATE assets SET reference_rejected = 0, tags_json = '{}'
             WHERE reference_rejected = 1 OR tags_json != '{}'",
            [],
        )
        .map_err(|e| format!("reset image metadata: {e}"))?;
        for (rel_path, ed) in &manifest.assets {
            tx.execute(
                "UPDATE assets SET canvas_x = ?2, canvas_y = ?3, picked = ?4, note = ?5,
                        reference_rejected = ?6, tags_json = ?7 WHERE rel_path = ?1",
                params![
                    rel_path,
                    ed.x,
                    ed.y,
                    ed.picked,
                    ed.note,
                    ed.reference_rejected,
                    serde_json::to_string(&ed.tags).map_err(|e| e.to_string())?,
                ],
            )
            .map_err(|e| format!("sqlite sync manifest failed: {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("sqlite tx commit failed: {e}"))?;
        Ok(())
    }

    pub fn remove_by_rel_path(&self, rel_path: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let id: Option<String> = conn
            .query_row(
                "SELECT id FROM assets WHERE rel_path = ?1",
                params![rel_path],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(ref found_id) = id {
            conn.execute("DELETE FROM assets WHERE id = ?1", params![found_id])
                .map_err(|e| e.to_string())?;
        }
        Ok(id)
    }

    pub fn prune_missing(&self, existing: &HashSet<String>) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, rel_path FROM assets")
            .map_err(|e| e.to_string())?;
        let rows: Vec<(String, String)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        drop(stmt);

        let mut removed = Vec::new();
        for (id, rel_path) in rows {
            if !existing.contains(&rel_path) {
                conn.execute("DELETE FROM assets WHERE id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                removed.push(id);
            }
        }
        Ok(removed)
    }

    pub fn get_by_rel_path(&self, rel_path: &str) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, rel_path, name, media_kind, status, width, height, duration_ms, fps,
                    size_bytes, mtime_ms, thumb_file, audio_file, waveform_json,
                    canvas_x, canvas_y, picked, note, srt_text, error, reference_rejected, tags_json
             FROM assets WHERE rel_path = ?1",
            params![rel_path],
            Self::row_to_asset,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    // Structure lookups need only paths, not every waveform or subtitle.
    pub fn asset_paths(&self) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut query = conn
            .prepare("SELECT rel_path FROM assets")
            .map_err(|e| e.to_string())?;
        let rows = query
            .query_map([], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    pub fn list_assets(
        &self,
        query: Option<&str>,
        picked_only: bool,
    ) -> Result<Vec<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let q = query.map(|s| s.trim()).filter(|s| !s.is_empty());

        let sql = match (q.is_some(), picked_only) {
            (true, true) => {
                "SELECT id, rel_path, name, media_kind, status, width, height, duration_ms, fps,
                        size_bytes, mtime_ms, thumb_file, audio_file, waveform_json,
                        canvas_x, canvas_y, picked, note, srt_text, error, reference_rejected, tags_json
                 FROM assets
                 WHERE picked = 1 AND (LOWER(rel_path) LIKE ?1 OR LOWER(note) LIKE ?1)
                 ORDER BY rel_path ASC"
            }
            (true, false) => {
                "SELECT id, rel_path, name, media_kind, status, width, height, duration_ms, fps,
                        size_bytes, mtime_ms, thumb_file, audio_file, waveform_json,
                        canvas_x, canvas_y, picked, note, srt_text, error, reference_rejected, tags_json
                 FROM assets
                 WHERE LOWER(rel_path) LIKE ?1 OR LOWER(note) LIKE ?1
                 ORDER BY rel_path ASC"
            }
            (false, true) => {
                "SELECT id, rel_path, name, media_kind, status, width, height, duration_ms, fps,
                        size_bytes, mtime_ms, thumb_file, audio_file, waveform_json,
                        canvas_x, canvas_y, picked, note, srt_text, error, reference_rejected, tags_json
                 FROM assets
                 WHERE picked = 1
                 ORDER BY rel_path ASC"
            }
            (false, false) => {
                "SELECT id, rel_path, name, media_kind, status, width, height, duration_ms, fps,
                        size_bytes, mtime_ms, thumb_file, audio_file, waveform_json,
                        canvas_x, canvas_y, picked, note, srt_text, error, reference_rejected, tags_json
                 FROM assets
                 ORDER BY rel_path ASC"
            }
        };

        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let assets = if let Some(q_str) = q {
            let pattern = format!("%{}%", q_str.to_lowercase());
            stmt.query_map(params![pattern], Self::row_to_asset)
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect()
        } else {
            stmt.query_map([], Self::row_to_asset)
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect()
        };
        Ok(assets)
    }

    pub fn counts(&self) -> Result<(usize, usize, usize, usize, usize), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT status, COUNT(*) FROM assets GROUP BY status")
            .map_err(|e| e.to_string())?;
        let mut total = 0usize;
        let mut ready = 0usize;
        let mut thumb_ready = 0usize;
        let mut pending = 0usize;
        let mut errored = 0usize;

        let rows = stmt
            .query_map([], |row| {
                let st: String = row.get(0)?;
                let cnt: i64 = row.get(1)?;
                Ok((st, cnt as usize))
            })
            .map_err(|e| e.to_string())?;

        for row in rows.flatten() {
            total += row.1;
            match row.0.as_str() {
                "ready" => ready += row.1,
                "thumb_ready" => thumb_ready += row.1,
                "pending" => pending += row.1,
                "error" => errored += row.1,
                _ => {}
            }
        }
        Ok((total, ready, thumb_ready, pending, errored))
    }

    fn get_asset_locked(conn: &Connection, id: &str) -> Result<Option<Asset>, String> {
        conn.query_row(
            "SELECT id, rel_path, name, media_kind, status, width, height, duration_ms, fps,
                    size_bytes, mtime_ms, thumb_file, audio_file, waveform_json,
                    canvas_x, canvas_y, picked, note, srt_text, error, reference_rejected, tags_json
             FROM assets WHERE id = ?1",
            params![id],
            Self::row_to_asset,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    fn row_to_asset(row: &rusqlite::Row<'_>) -> rusqlite::Result<Asset> {
        let kind_str: String = row.get(3)?;
        let status_str: String = row.get(4)?;
        let duration: Option<i64> = row.get(7)?;
        let size_bytes: i64 = row.get(9)?;
        let wf_json: Option<String> = row.get(13)?;
        let waveform = wf_json.and_then(|s| serde_json::from_str::<Vec<f32>>(&s).ok());
        let picked_int: i64 = row.get(16)?;
        Ok(Asset {
            id: row.get(0)?,
            rel_path: row.get(1)?,
            name: row.get(2)?,
            media_kind: MediaKind::from_str(&kind_str),
            status: AssetStatus::from_str(&status_str),
            width: row.get(5)?,
            height: row.get(6)?,
            duration_ms: duration.map(|v| v.max(0) as u64),
            fps: row.get(8)?,
            size_bytes: size_bytes.max(0) as u64,
            mtime_ms: row.get(10)?,
            thumb_file: row.get(11)?,
            audio_file: row.get(12)?,
            waveform,
            canvas_x: row.get(14)?,
            canvas_y: row.get(15)?,
            picked: picked_int != 0,
            reference_rejected: row.get(20)?,
            tags: serde_json::from_str(&row.get::<_, String>(21)?).unwrap_or_default(),
            note: row.get(17)?,
            srt_text: row.get(18)?,
            error: row.get(19)?,
        })
    }
}
