use super::*;

#[derive(Deserialize, serde::Serialize)]
pub(super) struct Queue {
    name: String,
    pub assignee: Option<String>,
    pub active: bool,
    pub revision: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    id: Option<String>,
    revision: Option<u64>,
    name: String,
    assignee: Option<String>,
    active: bool,
}

pub(super) async fn list(State(store): State<App>, headers: HeaderMap) -> JsonResult {
    run(store, headers, false, |data, user| {
        let mut items = Vec::new();
        for (id, queue) in &data.queues {
            let mut item = json!({"id": id, "name": queue.name, "active": queue.active});
            if user.role == Role::Admin {
                item["assignee"] = json!(queue.assignee);
                item["revision"] = json!(queue.revision);
            }
            items.push(item);
        }
        ok(json!(items))
    })
    .await
}

pub(super) async fn save(
    State(store): State<App>,
    headers: HeaderMap,
    Json(input): Json<Change>,
) -> JsonResult {
    run(store, headers, true, move |data, user| {
        admin(&user)?;
        let name = cleaned(input.name, 64)?;
        let (id, revision) = if let Some(id) = input.id {
            let queue = data.queues.get(&id).ok_or_else(Fault::missing)?;
            if Some(queue.revision) != input.revision {
                return Err(Fault::conflict());
            }
            (id, queue.revision + 1)
        } else {
            (Uuid::new_v4().to_string(), 1)
        };
        if data
            .queues
            .iter()
            .any(|(key, q)| *key != id && q.name.to_lowercase() == name.to_lowercase())
        {
            return Err(Fault::conflict());
        }
        if let Some(target) = &input.assignee {
            if !data
                .accounts
                .get(target)
                .is_some_and(|a| a.user.active && a.user.role.staff())
            {
                return Err(Fault::invalid());
            }
        }
        let queue = Queue {
            name,
            revision,
            assignee: input.assignee,
            active: input.active,
        };
        let mut result = json!(queue);
        result["id"] = json!(id);
        data.queues.insert(id, queue);
        ok(result)
    })
    .await
}
