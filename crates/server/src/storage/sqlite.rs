use std::path::Path;
use std::str::FromStr;
use std::time::Duration;

use async_trait::async_trait;
use sqlx::Row;
use sqlx::sqlite::{
    SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteRow,
    SqliteSynchronous,
};

use super::{Envelope, EnvelopeRef, Storage, StorageError, StorageResult};
use crate::model::{Comment, Paste, PasteHeader};

impl From<sqlx::Error> for StorageError {
    fn from(e: sqlx::Error) -> Self {
        match e.as_database_error() {
            Some(db) if db.is_unique_violation() => Self::AlreadyExists,
            _ => Self::Backend(e.to_string()),
        }
    }
}

impl From<sqlx::migrate::MigrateError> for StorageError {
    fn from(e: sqlx::migrate::MigrateError) -> Self {
        Self::Backend(format!("migration failed: {e}"))
    }
}

/// Expired pastes deleted per transaction, so a large purge never holds the
/// write lock long enough to time out concurrent writers.
const PURGE_BATCH: i64 = 500;

/// SQLite backend (WAL mode). Schema lives in `migrations/`.
pub struct SqliteStorage {
    pool: SqlitePool,
}

impl SqliteStorage {
    /// Opens (creating if needed) the database file and runs migrations.
    pub async fn open(path: &Path) -> StorageResult<Self> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            tokio::fs::create_dir_all(parent).await?;
        }
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5));
        Self::connect(options, 8).await
    }

    /// Private in-memory database, mainly for tests.
    pub async fn in_memory() -> StorageResult<Self> {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")?.foreign_keys(true);
        // Every connection to `:memory:` is a distinct database: use exactly one.
        Self::connect(options, 1).await
    }

    async fn connect(options: SqliteConnectOptions, max: u32) -> StorageResult<Self> {
        let pool = SqlitePoolOptions::new()
            .max_connections(max)
            .min_connections(if max == 1 { 1 } else { 0 })
            .idle_timeout(if max == 1 {
                None
            } else {
                Some(Duration::from_secs(600))
            })
            .max_lifetime(if max == 1 {
                None
            } else {
                Some(Duration::from_secs(3600))
            })
            .connect_with(options)
            .await?;
        sqlx::migrate!("./migrations").run(&pool).await?;
        Ok(Self { pool })
    }
}

fn paste_from_row(id: &str, row: &SqliteRow) -> StorageResult<Paste> {
    let data: Vec<u8> = row.try_get("data")?;
    let envelope: Envelope = serde_json::from_slice(&data)?;
    Ok(Paste {
        id: id.to_owned(),
        adata: envelope.adata,
        ct: envelope.ct,
        created: row.try_get("created_at")?,
        expire_at: row.try_get("expire_at")?,
    })
}

#[async_trait]
impl Storage for SqliteStorage {
    async fn create_paste(&self, paste: &Paste) -> StorageResult<()> {
        let data = serde_json::to_vec(&EnvelopeRef::new(&paste.adata, &paste.ct))?;
        let adata = serde_json::to_string(&paste.adata)?;
        sqlx::query(
            "INSERT INTO pastes (id, data, adata, expire_at, burn, discussion, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&paste.id)
        .bind(data)
        .bind(adata)
        .bind(paste.expire_at)
        .bind(paste.burn_after_reading())
        .bind(paste.discussion())
        .bind(paste.created)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn paste_header(&self, id: &str) -> StorageResult<Option<PasteHeader>> {
        let Some(row) = sqlx::query(
            "SELECT COALESCE(adata, json_extract(CAST(data AS TEXT), '$.adata')) AS adata, \
             expire_at FROM pastes WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        else {
            return Ok(None);
        };
        let adata: String = row.try_get("adata")?;
        Ok(Some(PasteHeader {
            adata: serde_json::from_str(&adata)?,
            expire_at: row.try_get("expire_at")?,
        }))
    }

    async fn read_paste(&self, id: &str) -> StorageResult<Option<(Paste, Vec<Comment>)>> {
        let Some(row) =
            sqlx::query("SELECT burn, data, expire_at, created_at FROM pastes WHERE id = ?")
                .bind(id)
                .fetch_optional(&self.pool)
                .await?
        else {
            return Ok(None);
        };

        if row.try_get::<bool, _>("burn")? {
            // A single DELETE ... RETURNING statement is atomic: only one
            // concurrent reader gets the row back.
            return sqlx::query(
                "DELETE FROM pastes WHERE id = ? RETURNING data, expire_at, created_at",
            )
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .map(|row| Ok((paste_from_row(id, &row)?, Vec::new())))
            .transpose();
        }

        let paste = paste_from_row(id, &row)?;
        let rows = sqlx::query(
            "SELECT id, parent_id, data, created_at FROM comments \
             WHERE paste_id = ? ORDER BY created_at, rowid",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await?;
        let comments = rows
            .iter()
            .map(|row| {
                let data: Vec<u8> = row.try_get("data")?;
                let envelope: Envelope = serde_json::from_slice(&data)?;
                Ok(Comment {
                    id: row.try_get("id")?,
                    paste_id: id.to_owned(),
                    parent_id: row.try_get("parent_id")?,
                    adata: envelope.adata,
                    ct: envelope.ct,
                    created: row.try_get("created_at")?,
                })
            })
            .collect::<StorageResult<Vec<_>>>()?;
        Ok(Some((paste, comments)))
    }

    async fn delete_paste(&self, id: &str) -> StorageResult<bool> {
        let result = sqlx::query("DELETE FROM pastes WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected() > 0)
    }

    async fn create_comment(&self, comment: &Comment, max_comments: u64) -> StorageResult<()> {
        let data = serde_json::to_vec(&EnvelopeRef::new(&comment.adata, &comment.ct))?;
        let result = sqlx::query(
            "INSERT INTO comments (id, paste_id, parent_id, data, created_at) \
             SELECT ?, ?, ?, ?, ? \
             WHERE (SELECT COUNT(*) FROM comments WHERE paste_id = ?) < ?",
        )
        .bind(&comment.id)
        .bind(&comment.paste_id)
        .bind(&comment.parent_id)
        .bind(data)
        .bind(comment.created)
        .bind(&comment.paste_id)
        .bind(i64::try_from(max_comments).unwrap_or(i64::MAX))
        .execute(&self.pool)
        .await?;
        if result.rows_affected() == 0 {
            return Err(StorageError::Full);
        }
        Ok(())
    }

    async fn comment_exists(&self, paste_id: &str, comment_id: &str) -> StorageResult<bool> {
        let row = sqlx::query("SELECT 1 FROM comments WHERE id = ? AND paste_id = ?")
            .bind(comment_id)
            .bind(paste_id)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row.is_some())
    }

    async fn purge_expired(&self, now: i64) -> StorageResult<u64> {
        let mut purged = 0;
        loop {
            let deleted = sqlx::query(
                "DELETE FROM pastes WHERE id IN (SELECT id FROM pastes \
                 WHERE expire_at IS NOT NULL AND expire_at <= ? LIMIT ?)",
            )
            .bind(now)
            .bind(PURGE_BATCH)
            .execute(&self.pool)
            .await?
            .rows_affected();
            purged += deleted;
            if deleted < PURGE_BATCH as u64 {
                return Ok(purged);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[tokio::test]
    async fn header_falls_back_to_the_stored_envelope() {
        let storage = SqliteStorage::in_memory().await.unwrap();
        let adata = json!([
            ["aXY=", "c2FsdA==", 100000, 256, 128, "aes", "gcm", "zlib"],
            "plaintext",
            1,
            0
        ]);
        let paste = Paste {
            id: "0123456789abcdef".into(),
            adata: adata.clone(),
            ct: "eA==".into(),
            created: 1,
            expire_at: Some(10),
        };
        storage.create_paste(&paste).await.unwrap();
        let expected = PasteHeader {
            adata,
            expire_at: Some(10),
        };
        assert_eq!(
            storage.paste_header(&paste.id).await.unwrap(),
            Some(expected.clone())
        );

        sqlx::query("UPDATE pastes SET adata = NULL")
            .execute(&storage.pool)
            .await
            .unwrap();
        assert_eq!(
            storage.paste_header(&paste.id).await.unwrap(),
            Some(expected)
        );
    }
}
