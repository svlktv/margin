use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const PUBLICATIONS: TableDefinition<&str, &str> = TableDefinition::new("publications");
const DOCUMENTS: TableDefinition<(&str, &str), &str> = TableDefinition::new("documents");

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    pub id: String,
    pub revision: String,
    pub title: String,
    pub space_id: String,
    pub object_id: String,
    pub updated_at: u64,
    pub files: Vec<String>,
}

pub struct Store(Database);

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Database::create(path)?;
        let transaction = db.begin_write()?;
        transaction.open_table(PUBLICATIONS)?;
        transaction.open_table(DOCUMENTS)?;
        transaction.commit()?;
        Ok(Self(db))
    }

    pub fn get(&self, key: &str) -> Result<Option<Metadata>> {
        let transaction = self.0.begin_read()?;
        let table = transaction.open_table(PUBLICATIONS)?;
        table
            .get(key)?
            .map(|row| serde_json::from_str(row.value()))
            .transpose()
            .map_err(Into::into)
    }

    pub fn list(&self, publisher: &str) -> Result<Vec<Metadata>> {
        let prefix = format!("{publisher}/");
        let transaction = self.0.begin_read()?;
        let table = transaction.open_table(PUBLICATIONS)?;
        let mut result = Vec::new();
        for entry in table.range(prefix.as_str()..)? {
            let (key, value) = entry?;
            if !key.value().starts_with(&prefix) {
                break;
            }
            result.push(serde_json::from_str(value.value())?);
        }
        Ok(result)
    }

    pub fn page(&self, id: &str, file: &str) -> Result<Option<String>> {
        let transaction = self.0.begin_read()?;
        let table = transaction.open_table(DOCUMENTS)?;
        Ok(table
            .get((id, file))?
            .map(|document| document.value().to_owned()))
    }

    pub fn publish(
        &self,
        key: &str,
        expected: Option<&str>,
        mut meta: Metadata,
        pages: Vec<(String, String)>,
    ) -> Result<Option<Metadata>> {
        let transaction = self.0.begin_write()?;
        {
            let mut publications = transaction.open_table(PUBLICATIONS)?;
            let mut documents = transaction.open_table(DOCUMENTS)?;
            let existing: Option<Metadata> = publications
                .get(key)?
                .map(|row| serde_json::from_str(row.value()))
                .transpose()?;
            if existing.as_ref().map(|old| old.revision.as_str()) != expected {
                return Ok(None);
            }
            if let Some(old) = existing {
                for file in &old.files {
                    documents.remove((old.id.as_str(), file.as_str()))?;
                }
                meta.id = old.id;
            }
            meta.revision = Uuid::new_v4().simple().to_string();
            meta.updated_at = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
            meta.files = pages.iter().map(|(name, _)| name.clone()).collect();
            for (file, html) in pages {
                documents.insert((meta.id.as_str(), file.as_str()), html.as_str())?;
            }
            publications.insert(key, serde_json::to_string(&meta)?.as_str())?;
        }
        transaction.commit()?;
        Ok(Some(meta))
    }

    pub fn remove(&self, key: &str, expected: &str) -> Result<bool> {
        let transaction = self.0.begin_write()?;
        {
            let mut publications = transaction.open_table(PUBLICATIONS)?;
            let mut documents = transaction.open_table(DOCUMENTS)?;
            let existing: Option<Metadata> = publications
                .get(key)?
                .map(|row| serde_json::from_str(row.value()))
                .transpose()?;
            let Some(meta) = existing else {
                return Ok(false);
            };
            if meta.revision != expected {
                return Ok(false);
            }
            for file in meta.files {
                documents.remove((meta.id.as_str(), file.as_str()))?;
            }
            publications.remove(key)?;
        }
        transaction.commit()?;
        Ok(true)
    }
}
