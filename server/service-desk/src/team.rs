use std::collections::BTreeMap;

use super::*;

// Only the internal Caddy route may supply a member name. The profile id
// narrows that identity to the selected vault, it never grants a role.
pub(super) enum Identity {
    Key(String),
    Member { login: String, profile: String },
}

fn valid_login(login: &str) -> bool {
    // The proxy authenticates the roster. Its logins also form DNS labels with a worker- prefix.
    login.len() <= 63 - "worker-".len()
        && login.starts_with(|c: char| c.is_ascii_lowercase())
        && !login.ends_with('-')
        && login
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

impl Identity {
    pub(super) fn from_headers(store: &Store, headers: &HeaderMap) -> Result<Self, Fault> {
        let unauthorized = || Fault(StatusCode::UNAUTHORIZED, "unauthorized");
        let field = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
        if store.team_admin.is_some() {
            let login = field("x-margin-member")
                .filter(|s| valid_login(s))
                .ok_or_else(unauthorized)?;
            let profile = field("x-margin-account")
                .filter(|s| document_key(s))
                .ok_or_else(unauthorized)?;
            Ok(Self::Member {
                login: login.into(),
                profile: profile.into(),
            })
        } else {
            field(KEY_HEADER)
                .and_then(digest)
                .map(Self::Key)
                .ok_or_else(unauthorized)
        }
    }

    pub(super) fn matches(&self, account: &Account) -> bool {
        match self {
            Self::Key(key) => account.login.is_none() && &account.digest == key,
            Self::Member { login, profile } => {
                account.login.as_ref() == Some(login) && account.profile.as_ref() == Some(profile)
            }
        }
    }
}

pub(super) fn configure(
    store: &mut Store,
    admin: String,
    links: Option<String>,
) -> Result<(), String> {
    if !valid_login(&admin) {
        return Err("Invalid MARGIN_DESK_TEAM_ADMIN".into());
    }
    {
        let links = links
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "{}".into());
        let links: BTreeMap<String, String> =
            serde_json::from_str(&links).map_err(|_| "Invalid MARGIN_DESK_LINKS")?;
        store
            .write(|data| {
                for (login, id) in links {
                    if !valid_login(&login)
                        || data
                            .accounts
                            .values()
                            .any(|a| a.login.as_ref() == Some(&login) && a.user.id != id)
                    {
                        return Err(Fault::invalid());
                    }
                    let account = data.accounts.get_mut(&id).ok_or_else(Fault::missing)?;
                    if account.login.as_ref().is_some_and(|old| old != &login) {
                        return Err(Fault::conflict());
                    }
                    account.login = Some(login);
                    account.digest.clear();
                }
                // A legacy administrator cannot sign in until explicitly linked.
                if data
                    .accounts
                    .values()
                    .any(|a| a.user.active && a.login.is_none())
                {
                    return Err(Fault::invalid());
                }
                Ok(())
            })
            .map_err(|_| "Link all active legacy accounts in MARGIN_DESK_LINKS")?;
    }
    store.team_admin = Some(admin);
    Ok(())
}

pub(super) fn profile(data: &Data, user: &User) -> JsonResult {
    let mut result = json!(user);
    result["librarySpaceId"] = json!(data.library_space_id);
    result["login"] = json!(data.accounts[&user.id].login);
    ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Start {
    name: String,
}

pub(super) async fn start(
    State(store): State<App>,
    headers: HeaderMap,
    Json(input): Json<Start>,
) -> JsonResult {
    let Identity::Member {
        login,
        profile: account_id,
    } = Identity::from_headers(&store, &headers)?
    else {
        return Err(Fault::forbidden());
    };
    let name = if input.name.trim().is_empty() {
        login.clone()
    } else {
        cleaned(input.name, 100)?
    };
    tokio::task::spawn_blocking(move || {
        store.write(|data| {
            let user = if let Some(account) = data
                .accounts
                .values_mut()
                .find(|a| a.login.as_ref() == Some(&login))
            {
                if !account.user.active
                    || account.profile.as_ref().is_some_and(|id| id != &account_id)
                {
                    return Err(Fault::forbidden());
                }
                account.profile = Some(account_id);
                if name != login {
                    account.user.name = name;
                }
                account.user.clone()
            } else {
                let role = if store.team_admin.as_ref() == Some(&login) {
                    Role::Admin
                } else {
                    Role::Employee
                };
                let user = User {
                    id: Uuid::new_v4().to_string(),
                    name,
                    role,
                    active: true,
                };
                data.accounts.insert(
                    user.id.clone(),
                    Account {
                        user: user.clone(),
                        digest: String::new(),
                        login: Some(login.clone()),
                        profile: Some(account_id),
                    },
                );
                user
            };
            // Early sessions may have recorded a login before the profile name loaded.
            if user.name != login {
                for ticket in data.tickets.values_mut() {
                    let people = std::iter::once(&mut ticket.author)
                        .chain(ticket.replies.iter_mut().map(|r| &mut r.author))
                        .chain(ticket.events.iter_mut().map(|e| &mut e.actor));
                    for person in people {
                        if person.id == user.id && person.name == login {
                            person.name.clone_from(&user.name);
                        }
                    }
                }
            }
            profile(data, &user)
        })
    })
    .await
    .map_err(Fault::database)?
}

pub(super) async fn members(State(store): State<App>, headers: HeaderMap) -> JsonResult {
    run(store, headers, false, |data, _| {
        ok(json!(
            data.accounts
                .values()
                .filter(|a| a.user.active)
                .map(|a| {
                    let mut person = public_user(&a.user);
                    if let Some(login) = &a.login {
                        if login != &a.user.name {
                            person["name"] = json!(format!("{} · {login}", a.user.name));
                        }
                    }
                    person
                })
                .collect::<Vec<_>>()
        ))
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Library {
    space_id: Option<String>,
}

pub(super) async fn library(
    State(store): State<App>,
    headers: HeaderMap,
    Json(input): Json<Library>,
) -> JsonResult {
    run(store, headers, true, move |data, user| {
        admin(&user)?;
        if input.space_id.as_ref().is_some_and(|id| !document_key(id)) {
            return Err(Fault::invalid());
        }
        data.library_space_id = input.space_id;
        profile(data, &user)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Participant {
    user_id: String,
    add: bool,
}

pub(super) async fn participant(
    State(store): State<App>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    Json(input): Json<Participant>,
) -> JsonResult {
    run(store, headers, true, move |data, user| {
        let ticket = visible_ticket(data, id, &user)?;
        if !user.role.staff() && ticket.author.id != user.id {
            return Err(Fault::forbidden());
        }
        if ticket.author.id == input.user_id
            || (input.add
                && !data
                    .accounts
                    .get(&input.user_id)
                    .is_some_and(|a| a.user.active))
        {
            return Err(Fault::invalid());
        }
        let ticket = data.tickets.get_mut(&id).expect("visible ticket");
        let changed = if input.add {
            ticket.participants.insert(input.user_id.clone())
        } else {
            ticket.participants.remove(&input.user_id)
        };
        if changed {
            ticket.revision += 1;
            ticket.updated_at = now();
        }
        let view = ticket.view(&user);
        if changed && input.add {
            data.notify(id, [input.user_id], NoticeKind::Participant);
        }
        ok(view)
    })
    .await
}

// Membership in Margin is independent of whether ticket access is enabled.
#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct CommonSpace {
    space_id: String,
    invite_cid: String,
    invite_key: String,
}

// Team owners can identify participants while Heart is still syncing display names.
// This permission belongs to the team owner, independent of ticket management.
pub(super) async fn directory(State(store): State<App>, headers: HeaderMap) -> JsonResult {
    let Identity::Member { login, .. } = Identity::from_headers(&store, &headers)? else {
        return Err(Fault::forbidden());
    };
    if store.team_admin.as_ref() != Some(&login) {
        return Err(Fault::forbidden());
    }
    tokio::task::spawn_blocking(move || {
        store.read_owned(|data| {
            let mut entries = serde_json::Map::new();
            for account in data.accounts.values() {
                if let (Some(profile), Some(login)) = (&account.profile, &account.login) {
                    entries.insert(
                        profile.clone(),
                        json!({"name": account.user.name, "login": login}),
                    );
                }
            }
            ok(Value::Object(entries))
        })
    })
    .await
    .map_err(Fault::database)?
}

fn publisher(data: &Data, login: &str, profile: &str, owner: &Option<String>) -> bool {
    owner.as_deref() == Some(login)
        || data.accounts.values().any(|a| {
            a.login.as_deref() == Some(login)
                && a.profile.as_deref() == Some(profile)
                && a.user.active
                && a.user.role.staff()
        })
}

fn published_by(data: &Data, id: &str, owner: &Option<String>) -> Option<String> {
    data.space_publishers.get(id).or(owner.as_ref()).cloned()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Unpublish {
    new_owner_profile: Option<String>,
    space_id: String,
    invite_cid: String,
}

pub(super) async fn unpublish(
    State(store): State<App>,
    headers: HeaderMap,
    Json(input): Json<Unpublish>,
) -> JsonResult {
    let Identity::Member { login, .. } = Identity::from_headers(&store, &headers)? else {
        return Err(Fault::forbidden());
    };
    tokio::task::spawn_blocking(move || {
        store.write(|data| {
            let id = &input.space_id;
            if store.team_admin.as_ref() != Some(&login)
                && published_by(data, id, &store.team_admin).as_ref() != Some(&login)
            {
                return Err(Fault::forbidden());
            }
            if data
                .additional_spaces
                .get(id)
                .is_none_or(|item| item.invite_cid != input.invite_cid)
            {
                return Err(Fault::conflict());
            }
            if let Some(profile) = &input.new_owner_profile {
                let successor = data
                    .accounts
                    .values()
                    .find(|account| {
                        account.profile.as_ref() == Some(profile) && account.user.active
                    })
                    .and_then(|account| account.login.clone())
                    .ok_or_else(Fault::invalid)?;
                data.space_publishers.insert(id.clone(), successor);
                return ok(json!(true));
            }
            data.additional_spaces.remove(id);
            data.space_publishers.remove(id);
            if data.library_space_id.as_ref() == Some(id) {
                data.library_space_id = data.common_space.as_ref().map(|v| v.space_id.clone());
            }
            ok(json!(true))
        })
    })
    .await
    .map_err(Fault::database)?
}

pub(super) async fn common_space(State(store): State<App>, headers: HeaderMap) -> JsonResult {
    let Identity::Member { login, profile } = Identity::from_headers(&store, &headers)? else {
        return Err(Fault::forbidden());
    };
    tokio::task::spawn_blocking(move || {
        store.read_owned(|data| {
            let mut result = json!({
                "owner": store.team_admin.as_ref() == Some(&login),
                "space": data.common_space,
                "additional": data.additional_spaces.values().collect::<Vec<_>>()
            });
            if publisher(&data, &login, &profile, &store.team_admin) {
                result["canPublish"] = json!(true);
            }
            let managed: Vec<_> = data
                .additional_spaces
                .keys()
                .filter(|id| published_by(&data, id, &store.team_admin).as_ref() == Some(&login))
                .collect();
            if !managed.is_empty() {
                result["managed"] = json!(managed);
            }
            ok(result)
        })
    })
    .await
    .map_err(Fault::database)?
}

pub(super) async fn register_space(
    State(store): State<App>,
    headers: HeaderMap,
    uri: axum::extract::OriginalUri,
    Json(input): Json<CommonSpace>,
) -> JsonResult {
    let Identity::Member { login, profile } = Identity::from_headers(&store, &headers)? else {
        return Err(Fault::forbidden());
    };
    if !uri.path().ends_with("/common-spaces") && store.team_admin.as_ref() != Some(&login) {
        return Err(Fault::forbidden());
    }
    if !document_key(&input.space_id)
        || !document_key(&input.invite_cid)
        || !(1..=512).contains(&input.invite_key.len())
    {
        return Err(Fault::invalid());
    }
    tokio::task::spawn_blocking(move || {
        store.write(|data| {
            if uri.path().ends_with("/common-spaces") {
                let allowed = if data.additional_spaces.contains_key(&input.space_id) {
                    published_by(data, &input.space_id, &store.team_admin).as_ref() == Some(&login)
                } else {
                    publisher(data, &login, &profile, &store.team_admin)
                };
                if !allowed {
                    return Err(Fault::forbidden());
                }
                if data
                    .common_space
                    .as_ref()
                    .is_none_or(|space| space.space_id == input.space_id)
                {
                    return Err(Fault::conflict());
                }
                data.space_publishers.insert(input.space_id.clone(), login);
                data.additional_spaces.insert(input.space_id.clone(), input);
                return ok(json!(true));
            }
            if let Some(current) = &data.common_space {
                if current.space_id != input.space_id {
                    return Err(Fault::conflict());
                }
            } else if data.library_space_id.is_none() {
                data.library_space_id = Some(input.space_id.clone());
            }
            data.common_space = Some(input);
            ok(json!(true))
        })
    })
    .await
    .map_err(Fault::database)?
}
