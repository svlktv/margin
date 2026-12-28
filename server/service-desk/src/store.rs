use std::path::Path;

use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition};

use crate::{Fault, attachments::Upload, model::Data};

// Each edit commits the ticket, history and corresponding notifications together.
const DESK: TableDefinition<&str, &[u8]> = TableDefinition::new("desk_v1");
const FILES: TableDefinition<&str, &[u8]> = TableDefinition::new("desk_reply_files_v1");

pub struct Store {
    db: Database,
    pub team_admin: Option<String>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let db = Database::create(path)?;
        let tx = db.begin_write()?;
        tx.open_table(DESK)?;
        tx.open_table(FILES)?;
        tx.commit()?;
        Ok(Self {
            db,
            team_admin: None,
        })
    }

    pub fn read_owned<T>(&self, action: impl FnOnce(Data) -> Result<T, Fault>) -> Result<T, Fault> {
        let tx = self.db.begin_read().map_err(Fault::database)?;
        let table = tx.open_table(DESK).map_err(Fault::database)?;
        action(load(&table)?)
    }

    pub fn expire(&self, time: u64) -> Result<(), Fault> {
        let due = self.read_owned(|data| {
            Ok(data
                .tickets
                .values()
                .any(|ticket| ticket.closes_at().is_some_and(|at| at <= time)))
        })?;
        if due {
            self.write(|data| {
                data.close_due(time);
                Ok(())
            })?;
        }
        Ok(())
    }

    pub fn write<T>(&self, action: impl FnOnce(&mut Data) -> Result<T, Fault>) -> Result<T, Fault> {
        self.write_with_files(|data| Ok((action(data)?, Vec::new())))
    }

    pub fn write_with_files<T>(
        &self,
        action: impl FnOnce(&mut Data) -> Result<(T, Vec<Upload>), Fault>,
    ) -> Result<T, Fault> {
        let tx = self.db.begin_write().map_err(Fault::database)?;
        let (result, uploads) = {
            let mut table = tx.open_table(DESK).map_err(Fault::database)?;
            let mut data = load(&table)?;
            // Enforce the deadline even between timer ticks, including concurrent reopens.
            data.close_due(crate::model::now());
            let result = action(&mut data)?;
            let serialized = serde_json::to_vec(&data).map_err(Fault::database)?;
            table
                .insert("workspace", serialized.as_slice())
                .map_err(Fault::database)?;
            result
        };
        if !uploads.is_empty() {
            let mut files = tx.open_table(FILES).map_err(Fault::database)?;
            for upload in uploads {
                files
                    .insert(upload.meta.id.as_str(), upload.bytes.as_slice())
                    .map_err(Fault::database)?;
            }
        }
        tx.commit().map_err(Fault::database)?;
        Ok(result)
    }

    pub fn read_file(
        &self,
        id: &str,
        authorize: impl FnOnce(Data) -> Result<(), Fault>,
    ) -> Result<Vec<u8>, Fault> {
        let tx = self.db.begin_read().map_err(Fault::database)?;
        let table = tx.open_table(DESK).map_err(Fault::database)?;
        authorize(load(&table)?)?;
        let files = tx.open_table(FILES).map_err(Fault::database)?;
        let file = files
            .get(id)
            .map_err(Fault::database)?
            .ok_or_else(Fault::missing)?;
        Ok(file.value().to_vec())
    }
}

fn load(table: &impl ReadableTable<&'static str, &'static [u8]>) -> Result<Data, Fault> {
    match table.get("workspace").map_err(Fault::database)? {
        Some(value) => serde_json::from_slice(value.value()).map_err(Fault::database),
        None => Ok(Data::default()),
    }
}
