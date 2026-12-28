use std::{
    collections::BTreeMap,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Employee,
    Specialist,
    Admin,
}

impl Role {
    pub fn staff(self) -> bool {
        matches!(self, Self::Specialist | Self::Admin)
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub name: String,
    pub role: Role,
    pub active: bool,
}

#[derive(Deserialize, Serialize)]
pub struct Account {
    pub user: User,
    pub digest: String,
    #[serde(default)]
    pub login: Option<String>,
    #[serde(default)]
    pub profile: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    WaitingSupport,
    InProgress,
    WaitingResponse,
    Done,
    Closed,
}

impl Status {
    pub fn transitions(self, staff: bool) -> &'static [Self] {
        use Status::*;
        match (self, staff) {
            (WaitingSupport, true) => &[InProgress],
            (InProgress, true) => &[WaitingResponse, Done, WaitingSupport],
            (WaitingResponse, true) => &[InProgress],
            (Done, _) => &[WaitingSupport],
            _ => &[],
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Low,
    #[default]
    Normal,
    High,
    Critical,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Document {
    pub id: String,
    pub space_id: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentPart {
    pub style: u8,
    pub r#type: String,
    pub text: String,
    pub marks: Vec<Mark>,
    pub checked: Option<bool>,
    pub lang: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Mark {
    pub r#type: u8,
    pub range: MarkRange,
    #[serde(default)]
    pub param: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct MarkRange {
    pub from: usize,
    pub to: usize,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub size: usize,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub author: User,
    pub body: String,
    pub internal: bool,
    pub documents: Vec<Document>,
    #[serde(default)]
    pub parts: Vec<ContentPart>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
    pub created_at: u64,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub actor: User,
    pub created_at: u64,
    pub status: Option<Status>,
    pub assignee: Option<String>,
    pub priority: Option<Priority>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ticket {
    #[serde(default)]
    pub queue_id: Option<String>,
    pub id: u64,
    pub revision: u64,
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub documents: Vec<Document>,
    #[serde(default)]
    pub parts: Vec<ContentPart>,
    pub status: Status,
    pub priority: Priority,
    pub author: User,
    pub assignee: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub participants: std::collections::BTreeSet<String>,
    #[serde(default)]
    pub linked: std::collections::BTreeSet<u64>,
    pub replies: Vec<Reply>,
    pub events: Vec<Event>,
}

impl Ticket {
    pub fn closes_at(&self) -> Option<u64> {
        if self.status != Status::Done {
            return None;
        }
        // Notes, assignment and priority changes must not restart the 48-hour window.
        let done_at = self
            .events
            .iter()
            .rev()
            .find(|event| event.status == Some(Status::Done))
            .map_or(self.updated_at, |event| event.created_at);
        Some(done_at.saturating_add(48 * 60 * 60 * 1000))
    }

    pub fn readable(&self, user: &User) -> bool {
        user.role.staff() || self.author.id == user.id || self.participants.contains(&user.id)
    }

    pub fn allowed_statuses(&self, user: &User) -> &'static [Status] {
        if !user.role.staff() && self.author.id != user.id {
            return &[];
        }
        if self.status == Status::InProgress
            && user.role.staff()
            && self.assignee.as_ref() != Some(&user.id)
        {
            return &[Status::WaitingSupport];
        }
        self.status.transitions(user.role.staff())
    }

    pub fn visible_replies(&self, user: &User) -> impl Iterator<Item = &Reply> {
        let staff = user.role.staff();
        self.replies
            .iter()
            .filter(move |reply| staff || !reply.internal)
    }

    pub fn view(&self, user: &User) -> serde_json::Value {
        let visible = self.visible_replies(user).collect::<Vec<_>>();
        serde_json::json!({
            "id": self.id, "queueId": self.queue_id, "revision": user.role.staff().then_some(self.revision), "title": self.title,
            "participants": self.participants, "description": self.description, "documents": self.documents, "parts": self.parts, "status": self.status, "priority": self.priority,
            "author": self.author, "assignee": self.assignee, "createdAt": self.created_at,
            "updatedAt": self.visible_updated_at(user), "replies": visible, "events": self.events,
            "allowedStatuses": self.allowed_statuses(user), "closesAt": self.closes_at()
        })
    }

    pub fn summary(&self, user: &User) -> serde_json::Value {
        serde_json::json!({
            "id": self.id, "queueId": self.queue_id, "title": self.title, "status": self.status, "priority": self.priority,
            "author": self.author, "assignee": self.assignee,
            "updatedAt": self.visible_updated_at(user)
        })
    }

    fn visible_updated_at(&self, user: &User) -> u64 {
        if user.role.staff() {
            self.updated_at
        } else {
            self.replies
                .iter()
                .filter(|reply| !reply.internal)
                .map(|reply| reply.created_at)
                .chain(self.events.iter().map(|event| event.created_at))
                .max()
                .unwrap_or(self.created_at)
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NoticeKind {
    NewTicket,
    InternalNote,
    Reply,
    Assigned,
    Unassigned,
    Participant,
    StatusChanged,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub id: u64,
    pub ticket_id: u64,
    pub recipient: String,
    pub kind: NoticeKind,
    #[serde(default)]
    pub status: Option<Status>,
    pub read: bool,
    pub created_at: u64,
}

impl Notice {
    pub fn visible_to(&self, user: &User, tickets: &BTreeMap<u64, Ticket>) -> bool {
        self.recipient == user.id
            && (!matches!(self.kind, NoticeKind::InternalNote) || user.role.staff())
            && tickets
                .get(&self.ticket_id)
                .is_some_and(|ticket| ticket.readable(user))
    }
}

#[derive(Default, Deserialize, Serialize)]
pub struct Data {
    #[serde(default)]
    pub queues: BTreeMap<String, super::queues::Queue>,
    #[serde(default)]
    pub space_publishers: BTreeMap<String, String>,
    #[serde(default)]
    pub additional_spaces: BTreeMap<String, super::team::CommonSpace>,
    #[serde(default)]
    pub common_space: Option<super::team::CommonSpace>,
    #[serde(default)]
    pub library_space_id: Option<String>,
    pub accounts: BTreeMap<String, Account>,
    pub tickets: BTreeMap<u64, Ticket>,
    #[serde(default)]
    pub submissions: BTreeMap<String, (u64, String)>,
    pub notices: Vec<Notice>,
    pub next_notice: u64,
}

impl Data {
    pub fn close_due(&mut self, time: u64) {
        let mut closed = Vec::new();
        for ticket in self.tickets.values_mut() {
            let Some(deadline) = ticket.closes_at().filter(|at| *at <= time) else {
                continue;
            };
            ticket.status = Status::Closed;
            ticket.updated_at = deadline;
            ticket.revision += 1;
            ticket.events.push(Event {
                actor: User {
                    id: "system".into(),
                    name: "Margin".into(),
                    role: Role::Employee,
                    active: false,
                },
                status: Some(Status::Closed),
                created_at: deadline,
                assignee: None,
                priority: None,
            });
            let mut recipients = ticket.participants.clone();
            recipients.insert(ticket.author.id.clone());
            recipients.extend(ticket.assignee.clone());
            closed.push((ticket.id, recipients));
        }
        for (id, recipients) in closed {
            self.notify(id, recipients, NoticeKind::StatusChanged);
        }
    }

    pub fn notify(
        &mut self,
        ticket_id: u64,
        recipients: impl IntoIterator<Item = String>,
        kind: NoticeKind,
    ) {
        let ticket = &self.tickets[&ticket_id];
        for id in recipients {
            if self.accounts.get(&id).is_some_and(|account| {
                account.user.active
                    && ticket.readable(&account.user)
                    && (!matches!(kind, NoticeKind::InternalNote) || account.user.role.staff())
            }) {
                self.next_notice += 1;
                self.notices.push(Notice {
                    id: self.next_notice,
                    ticket_id,
                    recipient: id,
                    kind,
                    status: matches!(kind, NoticeKind::StatusChanged).then_some(ticket.status),
                    read: false,
                    created_at: now(),
                });
            }
        }
    }

    pub fn team(&self, except: &str) -> Vec<String> {
        self.accounts
            .values()
            .filter(|account| {
                account.user.active && account.user.role.staff() && account.user.id != except
            })
            .map(|account| account.user.id.clone())
            .collect()
    }
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock before epoch")
        .as_millis() as u64
}
