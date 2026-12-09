use crate::models::{Asset, AssetStatus, BoardManifest, MediaKind};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;

pub struct IndexDb {
    conn: Mutex<Connection>,
}

impl IndexDb {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        let conn = Connection::open(db_path)
            .map_err(|e| format!("failed to open sqlite index: {e}"))?;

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
                proxy_file TEXT,
                audio_file TEXT,
                waveform_json TEXT,
                canvas_x REAL NOT NULL DEFAULT 0.0,
                canvas_y REAL NOT NULL DEFAULT 0.0,
                picked INTEGER NOT NULL DEFAULT 0,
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
                size_bytes, mtime_ms, thumb_file, proxy_file, audio_file, waveform_json,
                canvas_x, canvas_y, picked, note, srt_text, error
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9,
                ?10, ?11, ?12, ?13, ?14, ?15,
                ?16, ?17, ?18, ?19, ?20, ?21
            )
            ON CONFLICT(id) DO UPDATE SET
                rel_path = excluded.rel_path,
                name = excluded.name,
                media_kind = excluded.media_kind,
                status = excluded.status,
                size_bytes = excluded.size_bytes,
                mtime_ms = excluded.mtime_ms,
                thumb_file = COALESCE(excluded.thumb_file, assets.thumb_file),
                proxy_file = COALESCE(excluded.proxy_file, assets.proxy_file),
                audio_file = COALESCE(excluded.audio_file, assets.audio_file),
                waveform_json = COALESCE(excluded.waveform_json, assets.waveform_json),
                canvas_x = excluded.canvas_x,
                canvas_y = excluded.canvas_y,
                picked = excluded.picked,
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
                asset.proxy_file,
                asset.audio_file,
                waveform_json,
                asset.canvas_x,
                asset.canvas_y,
                if asset.picked { 1 } else { 0 },
                asset.note,
                asset.srt_text,
                asset.error,
            ],
        )
        .map_err(|e| format!("sqlite upsert failed: {e}"))?;
        Ok(())
    }

    pub fn update_stage_one(
        &self,
        id: &str,
        width: Option<u32>,
        height: Option<u32>,
        duration_ms: Option<u64>,
        fps: Option<f64>,
        thumb_file: Option<&str>,
        audio_file: Option<&str>,
        waveform: Option<&[f32]>,
        status: AssetStatus,
    ) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let wf_json = waveform.and_then(|w| serde_json::to_string(w).ok());
        conn.execute(
            "
            UPDATE assets
            SET width = COALESCE(?2, width),
                height = COALESCE(?3, height),
                duration_ms = COALESCE(?4, duration_ms),
                fps = COALESCE(?5, fps),
                thumb_file = COALESCE(?6, thumb_file),
                audio_file = COALESCE(?7, audio_file),
                waveform_json = COALESCE(?8, waveform_json),
                status = ?9,
                error = NULL
            WHERE id = ?1
            ",
            params![
                id,
                width,
                height,
                duration_ms.map(|v| v as i64),
                fps,
                thumb_file,
                audio_file,
                wf_json,
                status.as_str(),
            ],
        )
        .map_err(|e| format!("sqlite update_stage_one failed: {e}"))?;
        Self::get_asset_locked(&conn, id)
    }

    pub fn update_proxy_ready(
        &self,
        id: &str,
        proxy_file: &str,
        waveform: Option<&[f32]>,
    ) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let wf_json = waveform.and_then(|w| serde_json::to_string(w).ok());
        conn.execute(
            "
            UPDATE assets
            SET proxy_file = ?2,
                waveform_json = COALESCE(?3, waveform_json),
                status = 'ready',
                error = NULL
            WHERE id = ?1
            ",
            params![id, proxy_file, wf_json],
        )
        .map_err(|e| format!("sqlite update_proxy_ready failed: {e}"))?;
        Self::get_asset_locked(&conn, id)
    }

    pub fn update_error(&self, id: &str, err: &str) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "
            UPDATE assets
            SET status = CASE WHEN thumb_file IS NOT NULL OR audio_file IS NOT NULL THEN 'thumb_ready' ELSE 'error' END,
                error = ?2
            WHERE id = ?1
            ",
            params![id, err],
        )
        .map_err(|e| format!("sqlite update_error failed: {e}"))?;
        Self::get_asset_locked(&conn, id)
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
            conn.execute(
                "UPDATE assets SET note = ?2 WHERE id = ?1",
                params![id, n],
            )
            .map_err(|e| format!("sqlite update note failed: {e}"))?;
        }
        Self::get_asset_locked(&conn, id)
    }

    pub fn sync_from_manifest(&self, manifest: &BoardManifest) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("sqlite tx start failed: {e}"))?;
        for (rel_path, ed) in &manifest.assets {
            tx.execute(
                "UPDATE assets SET canvas_x = ?2, canvas_y = ?3, picked = ?4, note = ?5 WHERE rel_path = ?1",
                params![rel_path, ed.x, ed.y, if ed.picked { 1 } else { 0 }, ed.note],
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
                    size_bytes, mtime_ms, thumb_file, proxy_file, audio_file, waveform_json,
                    canvas_x, canvas_y, picked, note, srt_text, error
             FROM assets WHERE rel_path = ?1",
            params![rel_path],
            Self::row_to_asset,
        )
        .optional()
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
                        size_bytes, mtime_ms, thumb_file, proxy_file, audio_file, waveform_json,
                        canvas_x, canvas_y, picked, note, srt_text, error
                 FROM assets
                 WHERE picked = 1 AND (LOWER(rel_path) LIKE ?1 OR LOWER(note) LIKE ?1)
                 ORDER BY rel_path ASC"
            }
            (true, false) => {
                "SELECT id, rel_path, name, media_kind, status, width, height, duration_ms, fps,
                        size_bytes, mtime_ms, thumb_file, proxy_file, audio_file, waveform_json,
                        canvas_x, canvas_y, picked, note, srt_text, error
                 FROM assets
                 WHERE LOWER(rel_path) LIKE ?1 OR LOWER(note) LIKE ?1
                 ORDER BY rel_path ASC"
            }
            (false, true) => {
                "SELECT id, rel_path, name, media_kind, status, width, height, duration_ms, fps,
                        size_bytes, mtime_ms, thumb_file, proxy_file, audio_file, waveform_json,
                        canvas_x, canvas_y, picked, note, srt_text, error
                 FROM assets
                 WHERE picked = 1
                 ORDER BY rel_path ASC"
            }
            (false, false) => {
                "SELECT id, rel_path, name, media_kind, status, width, height, duration_ms, fps,
                        size_bytes, mtime_ms, thumb_file, proxy_file, audio_file, waveform_json,
                        canvas_x, canvas_y, picked, note, srt_text, error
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
                    size_bytes, mtime_ms, thumb_file, proxy_file, audio_file, waveform_json,
                    canvas_x, canvas_y, picked, note, srt_text, error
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
        let wf_json: Option<String> = row.get(14)?;
        let waveform = wf_json.and_then(|s| serde_json::from_str::<Vec<f32>>(&s).ok());
        let picked_int: i64 = row.get(17)?;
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
            proxy_file: row.get(12)?,
            audio_file: row.get(13)?,
            waveform,
            canvas_x: row.get(15)?,
            canvas_y: row.get(16)?,
            picked: picked_int != 0,
            note: row.get(18)?,
            srt_text: row.get(19)?,
            error: row.get(20)?,
        })
    }
}
