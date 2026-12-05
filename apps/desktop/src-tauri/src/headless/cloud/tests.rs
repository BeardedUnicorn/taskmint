use super::*;
use crate::backend::Clock;
use crate::headless::{ActedSession, ActedTimer, Shared};
use crate::store::json_file::tests::TempDir;
use crate::testing::start as started_at;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::io::Write;
use std::net::TcpListener;
use std::path::Path;
use std::sync::Mutex;
use taskmint_core::contract::launch::{PAUSE, RESUME};
use taskmint_core::sync::hash;
use taskmint_core::DayZone;

const DOCS: &str = "projects/demo/databases/(default)/documents";
const EMULATOR: &str = "http://127.0.0.1:8085/v1/projects/demo/databases/(default)/documents";

/// Answers a request (by its endpoint) in the cloud's place, or does
/// something first (another device writing) and lets the cloud answer.
type Hook = Box<dyn FnMut(&FakeCloud, &str) -> Option<Result<(u16, String), String>>>;

/// Firestore, as far as a round uses it: users/u1's data documents, written
/// by commits that meet their preconditions and the rules (every field, and
/// the account's epoch), each a second after the one before.
struct FakeCloud {
    docs: RefCell<BTreeMap<String, Value>>,
    seconds: RefCell<i64>,
    epoch: RefCell<u64>,
    /// Every request's address, in order.
    urls: RefCell<Vec<String>>,
    hook: RefCell<Option<Hook>>,
}

impl FakeCloud {
    fn new() -> Self {
        Self {
            docs: RefCell::default(),
            seconds: RefCell::new(started_at().timestamp()),
            epoch: RefCell::new(1),
            urls: RefCell::default(),
            hook: RefCell::default(),
        }
    }

    fn hook(
        &self,
        hook: impl FnMut(&FakeCloud, &str) -> Option<Result<(u16, String), String>> + 'static,
    ) {
        *self.hook.borrow_mut() = Some(Box::new(hook));
    }

    /// The endpoints asked, in order.
    fn asked(&self) -> Vec<String> {
        self.urls
            .borrow()
            .iter()
            .map(|url| url.split_once("/documents").unwrap().1.to_string())
            .collect()
    }

    /// Where a device that read everything so far would carry on from.
    fn cursor(&self) -> String {
        format!("{:012}.000000000", *self.seconds.borrow())
    }

    fn tick(&self) -> String {
        *self.seconds.borrow_mut() += 1;
        DateTime::from_timestamp(*self.seconds.borrow(), 0)
            .unwrap()
            .to_rfc3339_opts(SecondsFormat::Nanos, true)
    }

    fn store(&self, name: &str, mut fields: Value) {
        let time = self.tick();
        fields["updatedAt"] = json!({ "timestampValue": time });
        self.docs.borrow_mut().insert(
            name.to_string(),
            json!({ "name": name, "fields": fields, "createTime": time, "updateTime": time }),
        );
    }

    /// Another device (the Mac) writes `json` (None: deletes it) as `doc_id`.
    fn remote(&self, doc_id: &str, json: Option<&str>) {
        let (kind, id) = doc_id.split_once('~').unwrap();
        self.store(
            &format!("{}/users/u1/data/{}", DOCS, doc_id),
            json!({
                "kind": { "stringValue": kind },
                "id": { "stringValue": id },
                "json": json.map_or(json!({ "nullValue": null }), |json| json!({ "stringValue": json })),
                "hash": { "stringValue": json.map(hash).unwrap_or_default() },
                "deleted": { "booleanValue": json.is_none() },
                "deviceId": { "stringValue": "the-mac" },
                "schema": { "integerValue": "1" },
                "epoch": { "integerValue": "1" },
            }),
        );
    }

    fn fields(&self, doc_id: &str) -> Value {
        self.docs.borrow()[&format!("{}/users/u1/data/{}", DOCS, doc_id)]["fields"].clone()
    }

    fn json_of(&self, doc_id: &str) -> Value {
        serde_json::from_str(self.fields(doc_id)["json"]["stringValue"].as_str().unwrap()).unwrap()
    }

    fn query(&self, body: &Value) -> String {
        let after = body["structuredQuery"]["where"]["fieldFilter"]["value"]["timestampValue"]
            .as_str()
            .unwrap();
        let after = DateTime::parse_from_rfc3339(after).unwrap();
        let time = |doc: &Value| {
            DateTime::parse_from_rfc3339(
                doc["fields"]["updatedAt"]["timestampValue"]
                    .as_str()
                    .unwrap(),
            )
            .unwrap()
        };
        let mut docs: Vec<Value> = self
            .docs
            .borrow()
            .values()
            .filter(|doc| time(doc) > after)
            .cloned()
            .collect();
        docs.sort_by_key(time);
        let read: Vec<Value> = if docs.is_empty() {
            vec![json!({ "readTime": "x" })]
        } else {
            docs.into_iter()
                .map(|doc| json!({ "document": doc, "readTime": "x" }))
                .collect()
        };
        json!(read).to_string()
    }

    fn get(&self, body: &Value) -> String {
        let docs = self.docs.borrow();
        let read: Vec<Value> = body["documents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|name| match docs.get(name.as_str().unwrap()) {
                Some(doc) => json!({ "found": doc, "readTime": "x" }),
                None => json!({ "missing": name, "readTime": "x" }),
            })
            .collect();
        json!(read).to_string()
    }

    fn commit(&self, body: &Value) -> (u16, String) {
        let refuse = |code: u16, status: &str| {
            (
                code,
                json!({ "error": { "code": code, "status": status } }).to_string(),
            )
        };
        let writes = body["writes"].as_array().unwrap();
        for write in writes {
            let fields = write["update"]["fields"].as_object().unwrap();
            let mut keys: Vec<&str> = fields.keys().map(String::as_str).collect();
            keys.sort_unstable();
            assert_eq!(
                keys,
                ["deleted", "deviceId", "epoch", "hash", "id", "json", "kind", "schema"]
            );
            assert_eq!(
                write["updateTransforms"],
                json!([{ "fieldPath": "updatedAt", "setToServerValue": "REQUEST_TIME" }])
            );
            // The rules: the account's epoch
            if fields["epoch"]["integerValue"] != json!(self.epoch.borrow().to_string()) {
                return refuse(403, "PERMISSION_DENIED");
            }
            let docs = self.docs.borrow();
            let there = docs.get(write["update"]["name"].as_str().unwrap());
            let precondition = &write["currentDocument"];
            if precondition["exists"] == json!(false) && there.is_some() {
                return refuse(409, "ALREADY_EXISTS");
            }
            if let Some(time) = precondition["updateTime"].as_str() {
                if there.map(|doc| doc["updateTime"].as_str().unwrap()) != Some(time) {
                    return refuse(400, "FAILED_PRECONDITION");
                }
            }
        }
        for write in writes {
            self.store(
                write["update"]["name"].as_str().unwrap(),
                write["update"]["fields"].clone(),
            );
        }
        (
            200,
            json!({ "writeResults": [], "commitTime": "x" }).to_string(),
        )
    }
}

impl Transport for FakeCloud {
    fn post(&self, url: &str, body: &str) -> Result<(u16, String), String> {
        self.urls.borrow_mut().push(url.to_string());
        let endpoint = url.split_once("/documents").unwrap().1.to_string();
        let hook = self.hook.borrow_mut().take();
        if let Some(mut hook) = hook {
            let answer = hook(self, &endpoint);
            *self.hook.borrow_mut() = Some(hook);
            if let Some(answer) = answer {
                return answer;
            }
        }
        let body: Value = serde_json::from_str(body).unwrap();
        Ok(match endpoint.as_str() {
            "/users/u1:runQuery" => (200, self.query(&body)),
            ":batchGet" => (200, self.get(&body)),
            ":commit" => self.commit(&body),
            other => panic!("nothing asks for {}", other),
        })
    }
}

/// The phone's data in a fresh folder, linked to u1, with a clock to move.
struct Phone {
    shared: Shared,
    now: Arc<Mutex<DateTime<Utc>>>,
    dir: TempDir,
}

impl Phone {
    fn backend(&self) -> &LocalBackend {
        &self.shared.backend
    }

    fn now(&self) -> DateTime<Utc> {
        *self.now.lock().unwrap()
    }

    fn call(&self, name: &str, args: Value) -> Value {
        self.backend().call_named(name, args).unwrap()
    }

    fn act(&self, action: &str) -> Acted {
        act(self.backend(), self.now(), action)
    }

    fn round(&self, cloud: &FakeCloud, action: Option<&str>) -> Round {
        round(self.backend(), &link(), cloud, action, self.now())
    }

    fn status(&self) -> core_sync::SyncStatus {
        self.backend().read(core_sync::status)
    }

    /// Takes in what the cloud has, as the page's listener would: the
    /// documents, and the cursor past them.
    fn agree(&self, cloud: &FakeCloud, doc_ids: &[&str]) {
        let docs: Vec<Value> = doc_ids
            .iter()
            .map(|id| {
                json!({ "docId": id, "json": cloud.fields(id)["json"]["stringValue"], "schema": 1 })
            })
            .collect();
        self.call(
            "apply_sync_incoming",
            json!({ "docs": docs, "cursor": cloud.cursor() }),
        );
    }

    /// The data folder is gone, and nothing can be saved: until `mend`.
    fn break_folder(dir: &Path) {
        std::fs::remove_dir_all(dir).unwrap();
        std::fs::write(dir, "in the way").unwrap();
    }

    fn mend(&self) {
        std::fs::remove_file(&self.dir.0).unwrap();
        std::fs::create_dir_all(&self.dir.0).unwrap();
    }
}

fn phone() -> Phone {
    let dir = TempDir::new("cloud");
    let now = Arc::new(Mutex::new(started_at()));
    let clock = now.clone();
    let clock: Clock = Arc::new(move || *clock.lock().unwrap());
    let phone = Phone {
        shared: Shared::open(JsonFileStore::new(&dir.0), clock),
        now,
        dir,
    };
    phone.call(
        "link_sync_account",
        json!({ "uid": "u1", "epoch": 1, "mode": "merge" }),
    );
    phone
}

/// A phone that has read the cloud through (it's empty).
fn synced(cloud: &FakeCloud) -> Phone {
    let phone = phone();
    phone.agree(cloud, &[]);
    phone
}

fn link() -> Link {
    serde_json::from_value(json!({
        "uid": "u1", "epoch": 1, "projectId": "demo", "emulatorHost": "127.0.0.1"
    }))
    .unwrap()
}

/// The Mac's session s1 on Writing, with its timer running since 14:50.
fn session(notes: Option<&str>) -> String {
    json!({
        "id": "s1",
        "taskId": "t1",
        "taskName": "Writing",
        "notes": notes,
        "isActive": true,
        "date": "2026-03-02",
        "createdAt": "2026-03-02T14:50:00Z",
        "updatedAt": "2026-03-02T14:50:00Z",
        "timerInstances": [{
            "id": "i1",
            "sessionId": "s1",
            "startTime": "2026-03-02T14:50:00Z",
            "endTime": null,
            "duration": null,
            "isRunning": true,
            "isPaused": false,
            "pausedAt": null,
            "pausedDuration": 0,
            "resumedAt": null,
            "notes": null,
        }],
    })
    .to_string()
}

const S1: &str = "session~s1";

/// The Mac's Writing, paused at 15:00: ten minutes, at no rate.
fn paused() -> Option<ActedTimer> {
    Some(ActedTimer {
        task: "Writing".to_string(),
        counting_from_ms: None,
        began_today: true,
        day: DayZone::Local.day(started_at() - chrono::Duration::minutes(10)),
        session: ActedSession {
            time_ms: 600_000,
            ..ActedSession::default()
        },
    })
}

fn stopped(reason: Reason) -> Round {
    Round {
        acted: None,
        synced: false,
        reason: Some(reason),
    }
}

fn instance(cloud: &FakeCloud) -> Value {
    cloud.json_of(S1)["timerInstances"][0].clone()
}

#[test]
fn another_devices_timer_is_read_paused_and_written_back() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    // The Mac starts Writing; the phone hasn't heard
    cloud.remote(S1, Some(&session(None)));
    let read_to = cloud.cursor();

    let round = phone.round(&cloud, Some(PAUSE));
    assert_eq!(
        round,
        Round {
            acted: Some(Acted {
                done: true,
                timer: paused()
            }),
            synced: true,
            reason: None,
        }
    );
    assert_eq!(
        cloud.asked(),
        ["/users/u1:runQuery", ":batchGet", ":commit"]
    );

    // The cloud has the pause, as this phone's write
    let fields = cloud.fields(S1);
    let json = fields["json"]["stringValue"].as_str().unwrap();
    assert_eq!(fields["hash"]["stringValue"], json!(hash(json)));
    assert_eq!(fields["deleted"]["booleanValue"], json!(false));
    assert_eq!(
        fields["deviceId"]["stringValue"],
        json!(phone.status().device_id)
    );
    assert_eq!(fields["kind"]["stringValue"], json!("session"));
    assert_eq!(fields["id"]["stringValue"], json!("s1"));
    assert_eq!(fields["schema"]["integerValue"], json!("1"));
    assert_eq!(fields["epoch"]["integerValue"], json!("1"));
    assert_eq!(instance(&cloud)["isPaused"], json!(true));

    // Its write came back: nothing waits, and it read up to the Mac's
    let status = phone.status();
    assert_eq!(status.pending, 0);
    assert_eq!(status.cursor, Some(read_to));
}

#[test]
fn with_nothing_new_in_the_cloud_the_phones_own_timer_is_paused() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    cloud.remote(S1, Some(&session(None)));
    phone.agree(&cloud, &[S1]);
    let read_to = phone.status().cursor;

    let round = phone.round(&cloud, Some(PAUSE));
    assert_eq!(
        round.acted,
        Some(Acted {
            done: true,
            timer: paused()
        })
    );
    assert!(round.synced);
    assert_eq!(
        cloud.asked(),
        ["/users/u1:runQuery", ":batchGet", ":commit"]
    );
    // Nothing was read, so the cursor stays
    assert_eq!(phone.status().cursor, read_to);
    assert_eq!(instance(&cloud)["isPaused"], json!(true));
}

#[test]
fn a_change_made_here_is_written_without_reading_first() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    phone.call(
        "set_app_record",
        json!({ "key": "predefinedTasks", "value": [
            { "id": "t1", "name": "Writing", "createdAt": "x", "updatedAt": "x" }
        ] }),
    );
    // A button started it here already
    assert!(phone.act("start-task:t1").done);

    let round = phone.round(&cloud, None);
    assert_eq!(
        round,
        Round {
            acted: None,
            synced: true,
            reason: None
        }
    );
    assert_eq!(cloud.asked(), [":batchGet", ":commit"]);
    let session = cloud
        .docs
        .borrow()
        .values()
        .find(|doc| doc["fields"]["kind"]["stringValue"] == json!("session"))
        .unwrap()["fields"]["json"]["stringValue"]
        .clone();
    assert!(session.as_str().unwrap().contains("\"isRunning\":true"));
    assert!(cloud
        .docs
        .borrow()
        .contains_key(&format!("{}/users/u1/data/record~predefinedTasks", DOCS)));
    assert_eq!(phone.status().pending, 0);
    // Nothing more to send: nothing is read or written
    assert!(phone.round(&cloud, None).synced);
    assert_eq!(cloud.asked().len(), 2);
}

#[test]
fn a_change_from_elsewhere_is_merged_and_written_over() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    cloud.remote(S1, Some(&session(None)));
    phone.agree(&cloud, &[S1]);
    // The phone pauses; the Mac, meanwhile, writes a note on the session
    assert!(phone.act(PAUSE).done);
    cloud.remote(S1, Some(&session(Some("From the Mac"))));

    let round = phone.round(&cloud, None);
    assert!(round.synced);
    assert_eq!(cloud.asked(), [":batchGet", ":batchGet", ":commit"]);
    // Both: the Mac's note and the phone's pause
    assert_eq!(cloud.json_of(S1)["notes"], json!("From the Mac"));
    assert_eq!(instance(&cloud)["isPaused"], json!(true));
    assert_eq!(phone.status().pending, 0);
}

#[test]
fn a_write_made_between_the_read_and_the_commit_is_read_again() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    cloud.remote(S1, Some(&session(None)));
    phone.agree(&cloud, &[S1]);
    assert!(phone.act(PAUSE).done);
    // The Mac writes just as the phone commits: the commit's condition fails
    let mut written = false;
    cloud.hook(move |cloud, endpoint| {
        if endpoint == ":commit" && !written {
            written = true;
            cloud.remote(S1, Some(&session(Some("Just now"))));
        }
        None
    });

    assert!(phone.round(&cloud, None).synced);
    assert_eq!(
        cloud.asked(),
        [":batchGet", ":commit", ":batchGet", ":batchGet", ":commit"]
    );
    assert_eq!(cloud.json_of(S1)["notes"], json!("Just now"));
    assert_eq!(instance(&cloud)["isPaused"], json!(true));
}

#[test]
fn a_document_new_to_the_cloud_written_elsewhere_meanwhile_is_merged() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    // The phone has s1 the cloud hasn't (yet)
    phone.call(
        "apply_sync_incoming",
        json!({ "docs": [{ "docId": S1, "json": session(None), "schema": 1 }] }),
    );
    phone.call("unlink_sync_account", json!({}));
    phone.call(
        "link_sync_account",
        json!({ "uid": "u1", "epoch": 1, "mode": "merge" }),
    );
    phone.agree(&cloud, &[]);
    let mut written = false;
    cloud.hook(move |cloud, endpoint| {
        if endpoint == ":commit" && !written {
            written = true;
            cloud.remote(S1, Some(&session(Some("The Mac's"))));
        }
        None
    });

    assert!(phone.round(&cloud, None).synced);
    // Refused once as new (it isn't any more), then merged and written
    assert_eq!(
        cloud.asked(),
        [":batchGet", ":commit", ":batchGet", ":batchGet", ":commit"]
    );
    assert_eq!(
        cloud.fields(S1)["deviceId"]["stringValue"],
        json!(phone.status().device_id)
    );
    assert_eq!(phone.status().pending, 0);
}

#[test]
fn busy_twice_gives_up() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    phone.call(
        "set_app_record",
        json!({ "key": "predefinedTasks", "value": [
            { "id": "t1", "name": "Writing", "createdAt": "x", "updatedAt": "x" }
        ] }),
    );
    cloud.hook(|_, endpoint| {
        (endpoint == ":commit")
            .then(|| Ok((409, json!({ "error": { "status": "ABORTED" } }).to_string())))
    });
    assert_eq!(phone.round(&cloud, None), stopped(Reason::Busy));
    assert_eq!(
        cloud.asked(),
        [":batchGet", ":commit", ":batchGet", ":commit"]
    );
}

#[test]
fn a_cloud_copy_that_cant_be_read_is_left_for_the_page() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    cloud.remote(S1, Some(&session(None)));
    phone.agree(&cloud, &[S1]);
    assert!(phone.act(PAUSE).done);
    // Something this TaskMint can't read: merging it changes nothing here
    cloud.remote(S1, Some("not a session"));

    assert_eq!(phone.round(&cloud, None), stopped(Reason::Conflict));
    assert_eq!(cloud.asked(), [":batchGet"]);
    assert_eq!(
        cloud.fields(S1)["json"]["stringValue"],
        json!("not a session")
    );
}

#[test]
fn a_document_another_device_keeps_writing_gives_up_after_a_few_tries() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    cloud.remote(S1, Some(&session(None)));
    phone.agree(&cloud, &[S1]);
    assert!(phone.act(PAUSE).done);
    let mut notes = 0;
    cloud.hook(move |cloud, endpoint| {
        if endpoint == ":batchGet" {
            notes += 1;
            cloud.remote(S1, Some(&session(Some(&format!("Note {}", notes)))));
        }
        None
    });

    assert_eq!(phone.round(&cloud, None), stopped(Reason::Conflict));
    assert_eq!(cloud.asked(), [":batchGet", ":batchGet", ":batchGet"]);
    // What came was merged all the same
    assert_eq!(phone.status().pending, 1);
}

#[test]
fn a_deletion_is_read_and_written_as_one() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    cloud.remote(S1, Some(&session(None)));
    // s2 has no timer: one running in each would have one stopped here, a change the deletion wouldn't beat
    let s2 = json!({ "id": "s2", "taskId": "t1", "taskName": "Writing", "notes": null,
        "createdAt": "2026-03-02T14:00:00Z", "timerInstances": [] })
    .to_string();
    cloud.remote("session~s2", Some(&s2));
    phone.agree(&cloud, &[S1, "session~s2"]);
    // The Mac deletes s1, the phone s2
    cloud.remote(S1, None);
    phone.call("delete_session", json!({ "sessionId": "s2" }));

    // With s1 gone, there's no timer to pause
    let round = phone.round(&cloud, Some(PAUSE));
    assert_eq!(
        round.acted,
        Some(Acted {
            done: false,
            timer: None
        })
    );
    assert!(round.synced);
    let deleted = cloud.fields("session~s2");
    assert_eq!(deleted["json"], json!({ "nullValue": null }));
    assert_eq!(deleted["hash"]["stringValue"], json!(""));
    assert_eq!(deleted["deleted"]["booleanValue"], json!(true));
    assert!(phone
        .backend()
        .read(|workspace| workspace.sessions.is_empty()));
}

#[test]
fn a_document_id_with_escapes_passes_through() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    let mapping = json!({
        "projectId": "a/b", "projectName": "P", "taskId": "t1", "taskName": "Writing",
        "createdAt": "x", "updatedAt": "x",
    })
    .to_string();
    cloud.remote("mapping~a%2Fb", Some(&mapping));

    assert!(phone.round(&cloud, Some(RESUME)).synced);
    assert!(phone
        .backend()
        .read(|workspace| workspace.work_log_mappings[0].project_id == "a/b"));
}

#[test]
fn nothing_is_read_or_written_for_another_account() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    for link in [
        json!({ "uid": "u2", "epoch": 1, "projectId": "demo" }),
        json!({ "uid": "u1", "epoch": 2, "projectId": "demo" }),
    ] {
        let link: Link = serde_json::from_value(link).unwrap();
        assert_eq!(
            round(phone.backend(), &link, &cloud, Some(PAUSE), phone.now()),
            stopped(Reason::NotLinked)
        );
    }
    phone.call("unlink_sync_account", json!({}));
    assert_eq!(phone.round(&cloud, None), stopped(Reason::NotLinked));
    assert!(cloud.asked().is_empty());
}

#[test]
fn a_device_that_never_read_the_cloud_leaves_it_to_the_page() {
    let cloud = FakeCloud::new();
    // Linked, never read
    assert_eq!(
        phone().round(&cloud, Some(PAUSE)),
        stopped(Reason::NotSynced)
    );
    // A cursor this can't read is none
    let phone = phone();
    phone.call(
        "apply_sync_incoming",
        json!({ "docs": [], "cursor": "yesterday" }),
    );
    assert_eq!(phone.round(&cloud, None), stopped(Reason::NotSynced));
    assert!(cloud.asked().is_empty());
}

#[test]
fn no_connection_leaves_the_timer_as_it_was() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    cloud.remote(S1, Some(&session(None)));
    cloud.hook(|_, _| Some(Err("no route to host".to_string())));
    assert_eq!(phone.round(&cloud, Some(PAUSE)), stopped(Reason::Offline));
    assert!(phone
        .backend()
        .read(|workspace| workspace.sessions.is_empty()));
}

#[test]
fn a_moved_on_epoch_is_refused() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    cloud.remote(S1, Some(&session(None)));
    // The cloud data was deleted on another device: a new epoch
    *cloud.epoch.borrow_mut() = 2;
    let round = phone.round(&cloud, Some(PAUSE));
    // Paused here, all the same: the page finds the cloud reset when opened
    assert_eq!(
        round,
        Round {
            acted: Some(Acted {
                done: true,
                timer: paused()
            }),
            synced: false,
            reason: Some(Reason::Refused),
        }
    );
    // And a token the cloud doesn't take
    cloud.hook(|_, _| Some(Ok((401, String::new()))));
    assert_eq!(phone.round(&cloud, None), stopped(Reason::Refused));
}

#[test]
fn an_answer_that_cant_be_read_fails() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    for answer in [
        (200, "not json".to_string()),
        (200, json!({ "not": "a list" }).to_string()),
        (
            500,
            json!({ "error": { "status": "INTERNAL" } }).to_string(),
        ),
        (503, "Service Unavailable".to_string()),
    ] {
        let mut answer = Some(answer);
        cloud.hook(move |_, _| answer.take().map(Ok));
        assert_eq!(phone.round(&cloud, Some(PAUSE)), stopped(Reason::Failed));
    }
}

#[test]
fn a_read_before_writing_that_cant_be_read_fails() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    phone.call(
        "set_app_record",
        json!({ "key": "predefinedTasks", "value": [
            { "id": "t1", "name": "Writing", "createdAt": "x", "updatedAt": "x" }
        ] }),
    );
    cloud.hook(|_, endpoint| {
        (endpoint == ":batchGet").then(|| Ok((200, json!({ "not": "a list" }).to_string())))
    });
    assert_eq!(phone.round(&cloud, None), stopped(Reason::Failed));
    assert_eq!(cloud.asked(), [":batchGet"]);
}

#[test]
fn a_save_that_fails_stops_the_round() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    cloud.remote(S1, Some(&session(None)));
    // What was read can't be kept
    let dir = phone.dir.0.clone();
    cloud.hook(move |_, endpoint| {
        if endpoint == "/users/u1:runQuery" {
            Phone::break_folder(&dir);
        }
        None
    });
    assert_eq!(phone.round(&cloud, Some(PAUSE)), stopped(Reason::Failed));
    phone.mend();

    // Nor what's to be sent marked as on its way
    phone.agree(&cloud, &[S1]);
    assert!(phone.act(PAUSE).done);
    *cloud.hook.borrow_mut() = None;
    Phone::break_folder(&phone.dir.0);
    assert_eq!(phone.round(&cloud, None), stopped(Reason::Failed));
    phone.mend();

    // Nor what the cloud refused, merged
    cloud.remote(S1, Some(&session(Some("Elsewhere"))));
    let dir = phone.dir.0.clone();
    cloud.hook(move |_, endpoint| {
        if endpoint == ":batchGet" {
            Phone::break_folder(&dir);
        }
        None
    });
    assert_eq!(phone.round(&cloud, None), stopped(Reason::Failed));
    phone.mend();
}

#[test]
fn a_write_that_came_back_but_couldnt_be_kept_is_still_written() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    cloud.remote(S1, Some(&session(None)));
    phone.agree(&cloud, &[S1]);
    assert!(phone.act(PAUSE).done);
    let dir = phone.dir.0.clone();
    cloud.hook(move |_, endpoint| {
        if endpoint == ":commit" {
            Phone::break_folder(&dir);
        }
        None
    });
    assert!(phone.round(&cloud, None).synced);
    phone.mend();
    assert_eq!(instance(&cloud)["isPaused"], json!(true));
    // The page's listener brings it back later
    assert_eq!(phone.status().pending, 1);
}

#[test]
fn the_cloud_is_firestore_unless_the_link_names_an_emulator() {
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    phone.call(
        "set_app_record",
        json!({ "key": "predefinedTasks", "value": [
            { "id": "t1", "name": "Writing", "createdAt": "x", "updatedAt": "x" }
        ] }),
    );
    for host in [json!(null), json!("")] {
        let link: Link = serde_json::from_value(json!({
            "uid": "u1", "epoch": 1, "projectId": "demo", "emulatorHost": host
        }))
        .unwrap();
        round(phone.backend(), &link, &cloud, None, phone.now());
    }
    let urls = cloud.urls.borrow();
    assert!(urls[0].starts_with(
        "https://firestore.googleapis.com/v1/projects/demo/databases/(default)/documents:"
    ));
    assert!(urls.iter().all(|url| !url.starts_with(EMULATOR)));
}

#[test]
fn cursors_are_the_pages_and_times_firestores() {
    let cursor = "001772463600.123456000";
    assert_eq!(
        time_of(cursor).as_deref(),
        Some("2026-03-02T15:00:00.123456000Z")
    );
    let field = Field {
        timestamp_value: Some("2026-03-02T15:00:00.123456Z".to_string()),
        ..Field::default()
    };
    assert_eq!(cursor_of(&field).as_deref(), Some(cursor));
    for cursor in ["", "1772463600", "x.0", "1.x", "1.2000000000"] {
        assert_eq!(time_of(cursor), None, "{}", cursor);
    }
    for time in [None, Some("yesterday")] {
        let field = Field {
            timestamp_value: time.map(str::to_string),
            ..Field::default()
        };
        assert_eq!(cursor_of(&field), None);
    }
}

#[test]
fn a_document_without_a_schema_or_time_is_taken_for_a_newer_taskmints() {
    let doc: CloudDoc =
        serde_json::from_value(json!({ "name": format!("{}/users/u1/data/{}", DOCS, S1) }))
            .unwrap();
    assert_eq!(
        doc.incoming(),
        Incoming {
            doc_id: S1.to_string(),
            json: None,
            schema: u32::MAX
        }
    );
    // Read last: the cursor stays where it was, and the newer one is held
    let cloud = FakeCloud::new();
    let phone = synced(&cloud);
    let before = phone.status().cursor;
    cloud.hook(move |_, endpoint| {
        (endpoint == "/users/u1:runQuery").then(|| {
            Ok((
                200,
                json!([{ "document": { "name": format!("{}/users/u1/data/{}", DOCS, S1) } }])
                    .to_string(),
            ))
        })
    });
    assert!(phone.round(&cloud, Some(PAUSE)).synced);
    let status = phone.status();
    assert_eq!(status.cursor, before);
    assert_eq!(status.held, 1);
}

/// A server that answers one request with `reply` (raw HTTP), and hands
/// back the request it got.
fn server(reply: &'static str) -> (String, std::thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1/x:commit", listener.local_addr().unwrap());
    let handle = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut seen = Vec::new();
        let mut buffer = [0; 4096];
        while !String::from_utf8_lossy(&seen).contains("{\"writes\":[]}") {
            let read = std::io::Read::read(&mut stream, &mut buffer).unwrap();
            seen.extend_from_slice(&buffer[..read]);
        }
        stream.write_all(reply.as_bytes()).unwrap();
        String::from_utf8(seen).unwrap()
    });
    (url, handle)
}

#[test]
fn http_posts_as_the_user_and_hands_back_any_answer() {
    let http = Http::new("id-token-1");
    let (url, request) = server(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
    );
    assert_eq!(
        http.post(&url, "{\"writes\":[]}"),
        Ok((200, "{}".to_string()))
    );
    let request = request.join().unwrap();
    assert!(request.starts_with("POST /v1/x:commit "));
    assert!(
        request.contains("authorization: Bearer id-token-1")
            || request.contains("Authorization: Bearer id-token-1")
    );
    assert!(request
        .to_lowercase()
        .contains("content-type: application/json"));

    // An error's body too: it says what kind
    let (url, _) =
        server("HTTP/1.1 409 Conflict\r\nContent-Length: 7\r\nConnection: close\r\n\r\nABORTED");
    assert_eq!(
        http.post(&url, "{\"writes\":[]}"),
        Ok((409, "ABORTED".to_string()))
    );

    // A body cut short is no answer
    let (url, _) =
        server("HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{\"wr");
    assert!(http.post(&url, "{\"writes\":[]}").is_err());

    // Nor is nobody there
    let free = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1/x:commit", free.local_addr().unwrap());
    drop(free);
    assert!(http.post(&url, "{\"writes\":[]}").is_err());
}

#[test]
fn run_reads_the_link_and_says_what_came_of_it_as_json() {
    let dir = TempDir::new("cloud-run");
    // A link that isn't one
    let reply: Value = serde_json::from_str(&run(dir.0.clone(), "{}", "t", None)).unwrap();
    assert_eq!(
        reply,
        json!({ "acted": null, "synced": false, "reason": "failed" })
    );
    // This process's data (never linked in a test): nothing goes out
    let link = json!({ "uid": "u1", "epoch": 1, "projectId": "demo" }).to_string();
    let reply: Value = serde_json::from_str(&run(dir.0.clone(), &link, "t", Some(PAUSE))).unwrap();
    assert_eq!(
        reply,
        json!({ "acted": null, "synced": false, "reason": "notLinked" })
    );
}
