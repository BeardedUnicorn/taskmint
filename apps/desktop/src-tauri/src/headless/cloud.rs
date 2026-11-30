//! A timer button's change, synced with the cloud by the phone itself, with
//! TaskMint closed (docs/adr/0008-timer-buttons-sync.md).
//! Cloud sync is the page's (packages/client/src/cloud), and the page isn't
//! running: a timer another device started isn't in the phone's data yet,
//! and a pause made here would reach the other devices only once TaskMint
//! was next opened.
//!
//! So a round reads what the cloud has changed since this device last read
//! it, runs the button's action, and writes what this device has changed,
//! by the page's engine's rules, over Firestore's REST API:
//!
//! - A document's JSON goes in as the cloud has it and out as core gives
//!   it, never read and written again: its hash is of those bytes
//!   everywhere, which is how an echo is told from a change, and how
//!   `expects` is checked.
//! - A write replaces the cloud's copy only when that copy is one this
//!   device expects (OutgoingDoc.expects). The check and the write are one
//!   step: each write is made on condition that the document is still as it
//!   was read (or still missing). Another copy is a change this device
//!   hasn't seen: it's applied, and what that comes to is written instead.
//! - The cursor moves on only after a read of everything since it, in one
//!   go, as the page's listener reads.
//! - Nothing goes over the network inside a backend command: each one holds
//!   the data's one lock, which the app may be waiting on.
//!
//! Kotlin runs it (TimerSync.kt) with an ID token for the account the page
//! linked the phone to (WidgetSync.kt), in a job, which has the network a
//! receiver in the background doesn't.

use super::{act, shared, Acted};
use crate::backend::LocalBackend;
use crate::store::JsonFileStore;
use chrono::{DateTime, SecondsFormat, Utc};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use taskmint_core::contract::SYNC_SCHEMA;
use taskmint_core::sync::{self as core_sync, OutgoingDoc};

/// Writes in one commit, at most: Firestore takes 500 (firebaseStore.ts BATCH_SIZE).
const BATCH_SIZE: usize = 400;
/// How many times a round writes, merging what the cloud refused in between.
const PASSES: usize = 3;
/// How long one request may take.
const TIMEOUT: Duration = Duration::from_secs(15);

/// The account the page linked this device to (Android's BackgroundSyncLink,
/// without its token).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub uid: String,
    pub epoch: u64,
    pub project_id: String,
    /// The local Firestore emulator's host, in a dev build that uses one.
    #[serde(default)]
    pub emulator_host: Option<String>,
}

/// Why a round stopped short.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// This device doesn't sync with the link's account (or that epoch):
    /// nothing was read or written.
    NotLinked,
    /// It has never read the cloud through (no cursor): that's the page's
    /// first sync, which reads everything.
    NotSynced,
    /// The cloud couldn't be reached.
    Offline,
    /// The cloud said no: to the token, or by its rules (the cloud data was
    /// deleted since, and the epoch moved on).
    Refused,
    /// Another device wrote the same documents while this one did, twice.
    Busy,
    /// The cloud answered something else, the answer couldn't be read, or
    /// this device's data couldn't be saved.
    Failed,
    /// The cloud's copy of a document can't be merged here, or another
    /// device keeps writing it: the page sends it when TaskMint is opened.
    Conflict,
}

/// What a round came to.
#[derive(Debug, PartialEq, Serialize)]
pub struct Round {
    /// The button's action, once the cloud was read: how the timer stands.
    pub acted: Option<Acted>,
    /// The cloud has every change this device had.
    pub synced: bool,
    pub reason: Option<Reason>,
}

/// Firestore's REST API: sends `body` (JSON) to `url`, and gives the
/// reply's status and body. Err when there was no reply.
pub trait Transport {
    fn post(&self, url: &str, body: &str) -> Result<(u16, String), String>;
}

/// Over HTTPS (plain HTTP to the emulator), as the signed-in user.
pub struct Http {
    id_token: String,
}

impl Http {
    pub fn new(id_token: &str) -> Self {
        Self {
            id_token: id_token.to_string(),
        }
    }
}

impl Transport for Http {
    fn post(&self, url: &str, body: &str) -> Result<(u16, String), String> {
        let response = match ureq::post(url)
            .timeout(TIMEOUT)
            .set("Authorization", &format!("Bearer {}", self.id_token))
            .set("Content-Type", "application/json")
            .send_string(body)
        {
            Ok(response) | Err(ureq::Error::Status(_, response)) => response,
            Err(e) => return Err(e.to_string()),
        };
        let code = response.status();
        let mut text = String::new();
        // Not into_string, which stops at 10 MB: everything since the cursor can be more
        response
            .into_reader()
            .read_to_string(&mut text)
            .map_err(|e| e.to_string())?;
        Ok((code, text))
    }
}

/// A round on the data in `data_dir` (the app's data folder), opening it if
/// nothing in this process has, for the account `link` names (JSON), as the
/// user `id_token` is: the reply, as JSON, for TimerSync.kt. No `action`:
/// only this device's changes are sent.
pub fn run(data_dir: PathBuf, link: &str, id_token: &str, action: Option<&str>) -> String {
    let shared = shared(JsonFileStore::new(data_dir), Arc::new(Utc::now));
    let round = match serde_json::from_str::<Link>(link) {
        Ok(link) => round(
            &shared.backend,
            &link,
            &Http::new(id_token),
            action,
            (shared.clock)(),
        ),
        Err(_) => Round {
            acted: None,
            synced: false,
            reason: Some(Reason::Failed),
        },
    };
    json!(round).to_string()
}

/// Reads what the cloud has changed and runs `action` (a timer button's:
/// headless::act), then writes what this device has changed. With no
/// action it only writes: a button acted here already.
pub fn round(
    backend: &LocalBackend,
    link: &Link,
    net: &dyn Transport,
    action: Option<&str>,
    now: DateTime<Utc>,
) -> Round {
    let mut acted = None;
    let outcome = Cloud::of(backend, link, net).and_then(|cloud| {
        if let Some(action) = action {
            // The timer the button showed may be one this device hasn't heard of
            cloud.pull(backend)?;
            acted = Some(act(backend, now, action));
        }
        cloud.push(backend)
    });
    Round {
        acted,
        synced: outcome.is_ok(),
        reason: outcome.err(),
    }
}

/// The user's documents in the cloud, as this device reads and writes them.
struct Cloud<'a> {
    net: &'a dyn Transport,
    /// The database's documents' REST address.
    url: String,
    /// Where their names start.
    documents: String,
    uid: String,
    device_id: String,
    epoch: u64,
    /// When this device last read up to, as Firestore writes a time.
    read_to: String,
}

impl<'a> Cloud<'a> {
    fn of(backend: &LocalBackend, link: &Link, net: &'a dyn Transport) -> Result<Self, Reason> {
        let status = backend.read(core_sync::status);
        let linked = status
            .account
            .as_ref()
            .is_some_and(|account| account.uid == link.uid && account.epoch == link.epoch);
        if !linked {
            return Err(Reason::NotLinked);
        }
        let read_to = status
            .cursor
            .as_deref()
            .and_then(time_of)
            .ok_or(Reason::NotSynced)?;
        let host = match link
            .emulator_host
            .as_deref()
            .filter(|host| !host.is_empty())
        {
            Some(host) => format!("http://{}:8085", host),
            None => "https://firestore.googleapis.com".to_string(),
        };
        let documents = format!("projects/{}/databases/(default)/documents", link.project_id);
        Ok(Cloud {
            net,
            url: format!("{}/v1/{}", host, documents),
            documents,
            uid: link.uid.clone(),
            device_id: status.device_id,
            epoch: link.epoch,
            read_to,
        })
    }

    /// A document's full name.
    fn name(&self, doc_id: &str) -> String {
        format!("{}/users/{}/data/{}", self.documents, self.uid, doc_id)
    }

    /// Posts `body` to the documents' `path`, and gives the reply.
    fn post(&self, path: &str, body: Value) -> Result<Value, Reason> {
        let (code, text) = self
            .net
            .post(&format!("{}{}", self.url, path), &body.to_string())
            .map_err(|e| {
                log::warn!("Couldn't reach the cloud for {}: {}", path, e);
                Reason::Offline
            })?;
        if code == 200 {
            return serde_json::from_str(&text).map_err(|_| Reason::Failed);
        }
        let status = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|reply| reply["error"]["status"].as_str().map(str::to_owned))
            .unwrap_or_default();
        log::warn!("The cloud said {} {} to {}", code, status, path);
        Err(match (code, status.as_str()) {
            (401 | 403, _) => Reason::Refused,
            (_, "FAILED_PRECONDITION" | "ALREADY_EXISTS" | "ABORTED") => Reason::Busy,
            _ => Reason::Failed,
        })
    }

    /// Applies every document written since this device last read, and
    /// moves the cursor on past them.
    fn pull(&self, backend: &LocalBackend) -> Result<(), Reason> {
        let query = json!({ "structuredQuery": {
            "from": [{ "collectionId": "data" }],
            "where": { "fieldFilter": {
                "field": { "fieldPath": "updatedAt" },
                "op": "GREATER_THAN",
                "value": { "timestampValue": self.read_to },
            } },
            "orderBy": [{ "field": { "fieldPath": "updatedAt" }, "direction": "ASCENDING" }],
        } });
        let found: Vec<Found> = read(self.post(&format!("/users/{}:runQuery", self.uid), query)?)?;
        let docs: Vec<CloudDoc> = found.into_iter().filter_map(|item| item.document).collect();
        let Some(last) = docs.last() else {
            return Ok(());
        };
        // All of them, in one read: the last is as far as this device has read
        let cursor = cursor_of(&last.fields.updated_at);
        let incoming: Vec<Incoming> = docs.iter().map(CloudDoc::incoming).collect();
        apply(backend, &incoming, cursor)
    }

    /// Writes what this device has changed, merging what the cloud refused
    /// and writing that in its place.
    fn push(&self, backend: &LocalBackend) -> Result<(), Reason> {
        // Each document refused, and what this device expected of it then
        let mut refused_with: HashMap<String, Vec<String>> = HashMap::new();
        for _ in 0..PASSES {
            let outgoing: Vec<OutgoingDoc> = backend
                .call_named("get_sync_outgoing", json!({}))
                .ok()
                .and_then(|reply| serde_json::from_value(reply).ok())
                .ok_or(Reason::Failed)?;
            let waiting = outgoing.len();
            // Refused before, and expected the same of still: the cloud's
            // copy didn't move the baseline (it couldn't be read here), and
            // would only be refused again
            let fresh: Vec<OutgoingDoc> = outgoing
                .into_iter()
                .filter(|doc| refused_with.get(&doc.doc_id) != Some(&doc.expects))
                .collect();
            if fresh.is_empty() {
                return if waiting == 0 {
                    Ok(())
                } else {
                    Err(Reason::Conflict)
                };
            }
            let mut refused = Vec::new();
            for chunk in fresh.chunks(BATCH_SIZE) {
                refused.extend(self.write(backend, chunk)?);
            }
            if refused.is_empty() {
                return Ok(());
            }
            let docs: Vec<Incoming> = refused.iter().map(|(doc, _)| doc.clone()).collect();
            for (doc, expects) in refused {
                refused_with.insert(doc.doc_id, expects);
            }
            // What the cloud had, which this device hadn't seen: merged here, to be written next
            apply(backend, &docs, None)?;
        }
        // Still refused: another device keeps writing them
        Err(Reason::Conflict)
    }

    /// Writes `docs` where the cloud's copy is one this device expects, and
    /// gives back the cloud's copies of the others, each with what this
    /// device expected of it.
    fn write(
        &self,
        backend: &LocalBackend,
        docs: &[OutgoingDoc],
    ) -> Result<Vec<(Incoming, Vec<String>)>, Reason> {
        let names: Vec<String> = docs.iter().map(|doc| self.name(&doc.doc_id)).collect();
        let mut again = true;
        loop {
            let got: Vec<Got> = read(self.post(":batchGet", json!({ "documents": names }))?)?;
            let cloud: HashMap<String, CloudDoc> = got
                .into_iter()
                .filter_map(|got| got.found)
                .map(|doc| (doc.name.clone(), doc))
                .collect();
            let mut writes = Vec::new();
            let mut written = Vec::new();
            let mut refused = Vec::new();
            for (doc, name) in docs.iter().zip(&names) {
                let precondition = match cloud.get(name) {
                    // New to the cloud: written only while it still is
                    None => json!({ "exists": false }),
                    Some(theirs)
                        if theirs
                            .fields
                            .hash
                            .string_value
                            .as_ref()
                            .is_some_and(|hash| doc.expects.contains(hash)) =>
                    {
                        json!({ "updateTime": theirs.update_time })
                    }
                    Some(theirs) => {
                        refused.push((theirs.incoming(), doc.expects.clone()));
                        continue;
                    }
                };
                writes.push(self.write_of(doc, name, precondition));
                written.push(Incoming::echo(doc));
            }
            if writes.is_empty() {
                return Ok(refused);
            }
            match self.post(":commit", json!({ "writes": writes })) {
                // Another device wrote one of them since it was read: read them again, once
                Err(Reason::Busy) if again => again = false,
                committed => {
                    committed?;
                    // The writes, come back: the baseline moves on to them, as
                    // when the page's listener brings them. Kept or not, the
                    // cloud has them (the listener brings them later)
                    let _ = apply(backend, &written, None);
                    return Ok(refused);
                }
            }
        }
    }

    /// `doc` as Firestore's REST API writes it, under `name`, if the cloud's
    /// copy still meets `precondition`: the fields the rules ask for, with
    /// the server's time in updatedAt.
    fn write_of(&self, doc: &OutgoingDoc, name: &str, precondition: Value) -> Value {
        let text = |value: &str| json!({ "stringValue": value });
        json!({
            "update": {
                "name": name,
                "fields": {
                    "kind": text(&doc.kind),
                    "id": text(&doc.id),
                    "json": doc.json.as_deref().map_or(json!({ "nullValue": null }), text),
                    "hash": text(&doc.hash),
                    "deleted": { "booleanValue": doc.json.is_none() },
                    "deviceId": text(&self.device_id),
                    "schema": { "integerValue": SYNC_SCHEMA.to_string() },
                    "epoch": { "integerValue": self.epoch.to_string() },
                },
            },
            "updateTransforms": [{ "fieldPath": "updatedAt", "setToServerValue": "REQUEST_TIME" }],
            "currentDocument": precondition,
        })
    }
}

/// A reply read as a `T` (one line, so its every instantiation is covered
/// whole: llvm-cov scores a generic by its best one).
fn read<T: DeserializeOwned>(reply: Value) -> Result<T, Reason> {
    serde_json::from_value(reply).map_err(|_| Reason::Failed)
}

/// Hands `docs` to core as the cloud's (apply_sync_incoming), moving the
/// cursor to `cursor` when there's one.
fn apply(backend: &LocalBackend, docs: &[Incoming], cursor: Option<String>) -> Result<(), Reason> {
    backend
        .call_named(
            "apply_sync_incoming",
            json!({ "docs": docs, "cursor": cursor }),
        )
        .map(drop)
        .map_err(|_| Reason::Failed)
}

/// A document for apply_sync_incoming.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Incoming {
    doc_id: String,
    json: Option<String>,
    schema: u32,
}

impl Incoming {
    /// This device's write `doc`, as the cloud has it now.
    fn echo(doc: &OutgoingDoc) -> Self {
        Self {
            doc_id: doc.doc_id.clone(),
            json: doc.json.clone(),
            schema: SYNC_SCHEMA,
        }
    }
}

/// One of runQuery's replies: a document, or only the time it read at.
#[derive(Deserialize)]
struct Found {
    document: Option<CloudDoc>,
}

/// One of batchGet's replies: the document, or that it's missing.
#[derive(Deserialize)]
struct Got {
    found: Option<CloudDoc>,
}

/// A document as Firestore's REST API gives it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudDoc {
    name: String,
    #[serde(default)]
    fields: Fields,
    #[serde(default)]
    update_time: String,
}

impl CloudDoc {
    fn incoming(&self) -> Incoming {
        Incoming {
            doc_id: self.name.rsplit('/').next().unwrap_or_default().to_string(),
            // null for a deleted one
            json: self.fields.json.string_value.clone(),
            // One that can't be read is taken for a newer TaskMint's, and left alone
            schema: self
                .fields
                .schema
                .integer_value
                .as_deref()
                .and_then(|schema| schema.parse().ok())
                .unwrap_or(u32::MAX),
        }
    }
}

/// The document's fields a round reads.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fields {
    #[serde(default)]
    json: Field,
    #[serde(default)]
    hash: Field,
    #[serde(default)]
    schema: Field,
    #[serde(default)]
    updated_at: Field,
}

/// A field's value, of the kinds TaskMint writes (a null is none of them).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Field {
    string_value: Option<String>,
    integer_value: Option<String>,
    timestamp_value: Option<String>,
}

/// The page's cursor ("seconds.nanoseconds", zero-padded: firebaseStore.ts
/// cursorOf) as a time Firestore reads (RFC 3339).
fn time_of(cursor: &str) -> Option<String> {
    let (seconds, nanos) = cursor.split_once('.')?;
    let time = DateTime::from_timestamp(seconds.parse().ok()?, nanos.parse().ok()?)?;
    Some(time.to_rfc3339_opts(SecondsFormat::Nanos, true))
}

/// A time Firestore wrote, as the page's cursor.
fn cursor_of(field: &Field) -> Option<String> {
    let time = DateTime::parse_from_rfc3339(field.timestamp_value.as_deref()?).ok()?;
    Some(format!(
        "{:012}.{:09}",
        time.timestamp(),
        time.timestamp_subsec_nanos()
    ))
}

#[cfg(test)]
mod tests;
