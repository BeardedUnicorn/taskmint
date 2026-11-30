use super::*;
use crate::contract::TASKS_RECORD_KEY;
use serde_json::json;

fn session(id: &str, created: &str, timers: Value) -> TaskSession {
    serde_json::from_value(json!({
        "id": id,
        "taskId": "task_a",
        "taskName": "A",
        "notes": null,
        "createdAt": created,
        "timerInstances": timers,
    }))
    .unwrap()
}

fn timer(id: &str, start: &str, running: bool) -> Value {
    json!({
        "id": id,
        "sessionId": "s",
        "startTime": start,
        "endTime": if running { Value::Null } else { json!(start) },
        "duration": if running { Value::Null } else { json!(1000) },
        "isRunning": running,
        "isPaused": false,
        "pausedAt": null,
        "pausedDuration": 0,
        "resumedAt": null,
        "notes": null,
    })
}

fn entry(id: &str, minutes: f64) -> WorkLogEntry {
    serde_json::from_value(json!({
        "id": id,
        "kind": "timed",
        "createdAt": "2026-11-01T10:00:00Z",
        "workDay": "2026-11-01",
        "projectId": "p",
        "projectName": "P",
        "taskId": "task_a",
        "taskName": "A",
        "timeInMinutes": minutes,
        "amountCents": 100,
        "status": "paid",
    }))
    .unwrap()
}

fn mapping(project: &str, task: &str) -> ProjectTaskMapping {
    serde_json::from_value(json!({
        "projectId": project,
        "projectName": "P",
        "taskId": task,
        "taskName": "A",
        "createdAt": "x",
        "updatedAt": "x",
    }))
    .unwrap()
}

fn linked() -> Workspace {
    let mut workspace = Workspace::default();
    link(
        &mut workspace,
        SyncAccount {
            uid: "u1".into(),
            epoch: 1,
        },
    );
    workspace
}

fn incoming(id: &str, json: Option<String>) -> IncomingDoc {
    IncomingDoc {
        doc_id: id.to_string(),
        json,
        schema: SYNC_SCHEMA,
    }
}

fn session_json(session: &TaskSession) -> Option<String> {
    Some(serde_json::to_string(session).unwrap())
}

/// Brings `workspace` and the cloud into step on what it has now: every
/// entity comes back as its own echo.
fn agree(workspace: &mut Workspace) {
    let echoes = outgoing(workspace)
        .into_iter()
        .map(|doc| incoming(&doc.doc_id, doc.json))
        .collect();
    apply_incoming(workspace, echoes, None);
    assert!(outgoing(workspace).is_empty());
}

#[test]
fn kinds_have_names_and_parts() {
    let named: Vec<(&str, Parts)> = Kind::ALL.iter().map(|k| (k.name(), k.part())).collect();
    assert_eq!(
        named,
        [
            ("session", Parts::SESSIONS),
            ("worklog", Parts::WORK_LOGS),
            ("mapping", Parts::WORK_LOGS),
            ("record", Parts::RECORDS),
        ]
    );
}

#[test]
fn any_id_makes_a_document_id_and_back() {
    let id = doc_id(Kind::Session, "a/b c~ü.-_");
    assert_eq!(id, "session~a%2Fb%20c%7E%C3%BC.-_");
    assert_eq!(
        parse_doc_id(&id),
        Some((Kind::Session, "a/b c~ü.-_".to_string()))
    );
    assert_eq!(
        parse_doc_id("record~predefinedTasks"),
        Some((Kind::Record, "predefinedTasks".to_string()))
    );
    for bad in [
        "session",
        "thing~a",
        "worklog~%2",
        "worklog~%zz",
        "worklog~%FF",
        "worklog~%€",
        "record~theme-mode",
    ] {
        assert_eq!(parse_doc_id(bad), None, "{}", bad);
    }
}

#[test]
fn hashes_are_fnv1a_in_hex() {
    assert_eq!(hash(""), "cbf29ce484222325");
    assert_eq!(hash("a"), "af63dc4c8601ec8c");
    assert_eq!(
        Synced::of(None, None),
        Synced {
            hash: String::new(),
            json: None
        }
    );
}

#[test]
fn nothing_goes_out_until_linked_then_everything_does() {
    let mut workspace = Workspace::default();
    workspace.sessions.push(session("s1", "1", json!([])));
    assert!(outgoing(&workspace).is_empty());
    assert!(status(&workspace).account.is_none());

    let mut workspace = linked();
    workspace.sessions.push(session("s1", "1", json!([])));
    workspace.work_log_entries.push(entry("w1", 30.0));
    workspace.work_log_mappings.push(mapping("p", "task_a"));
    workspace.records.insert(TASKS_RECORD_KEY.into(), json!([]));
    workspace.records.insert("dailyGoal".into(), Value::Null);
    workspace.records.insert("theme".into(), json!(1));
    let out = outgoing(&workspace);
    let ids: Vec<(&str, &str, &str)> = out
        .iter()
        .map(|d| (d.doc_id.as_str(), d.kind.as_str(), d.id.as_str()))
        .collect();
    assert_eq!(
        ids,
        [
            ("mapping~p", "mapping", "p"),
            ("record~predefinedTasks", "record", "predefinedTasks"),
            ("session~s1", "session", "s1"),
            ("worklog~w1", "worklog", "w1"),
        ]
    );
    assert_eq!(out[1].json.as_deref(), Some("[]"));
    assert_eq!(out[1].hash, hash("[]"));
    let status = status(&workspace);
    assert_eq!(status.pending, 4);
    assert!(status.has_data);
}

#[test]
fn a_device_has_data_of_its_own_with_any_entity_or_record() {
    let mut workspace = Workspace::default();
    assert!(!status(&workspace).has_data);
    workspace.records.insert("dailyGoal".into(), Value::Null);
    assert!(!status(&workspace).has_data);
    for fill in [
        |w: &mut Workspace| w.sessions.push(session("s", "1", json!([]))),
        |w: &mut Workspace| w.work_log_entries.push(entry("w", 1.0)),
        |w: &mut Workspace| w.work_log_mappings.push(mapping("p", "t")),
        |w: &mut Workspace| {
            w.records.insert("dailyGoal".into(), json!({}));
        },
    ] {
        let mut workspace = Workspace::default();
        fill(&mut workspace);
        assert!(status(&workspace).has_data);
    }
}

#[test]
fn what_came_in_isnt_sent_back_and_deletions_go_out_as_such() {
    let mut workspace = linked();
    let s1 = session("s1", "1", json!([]));
    let applied = apply_incoming(
        &mut workspace,
        vec![
            incoming("session~s1", session_json(&s1)),
            incoming(
                "worklog~w1",
                Some(serde_json::to_string(&entry("w1", 5.0)).unwrap()),
            ),
            incoming(
                "mapping~p",
                Some(serde_json::to_string(&mapping("p", "task_a")).unwrap()),
            ),
            incoming("record~dailyGoal", Some(r#"{"targetAmount":40}"#.into())),
            incoming("record~dailyGoal", Some(r#"{"targetAmount":50}"#.into())),
        ],
        Some("c1".into()),
    );
    assert_eq!(applied.summary.applied, 5);
    assert_eq!(
        workspace.records["dailyGoal"],
        json!({ "targetAmount": 50 })
    );
    assert_eq!(
        applied.changed,
        Parts::SESSIONS | Parts::WORK_LOGS | Parts::RECORDS
    );
    assert_eq!(applied.records, ["dailyGoal"]);
    assert_eq!(workspace.revision("dailyGoal"), 2);
    assert_eq!(workspace.sessions, [s1]);
    assert!(outgoing(&workspace).is_empty());
    assert_eq!(status(&workspace).cursor.as_deref(), Some("c1"));

    // Removed here: deletions go out (tombstones)
    workspace.sessions.clear();
    workspace.work_log_mappings.clear();
    let out = outgoing(&workspace);
    assert_eq!(
        out.iter()
            .map(|d| (d.doc_id.as_str(), d.json.is_none(), d.hash.as_str()))
            .collect::<Vec<_>>(),
        [("mapping~p", true, ""), ("session~s1", true, "")]
    );
    // Their echoes settle it, and a tombstone for what's gone here is nothing
    let echoes = out.iter().map(|d| incoming(&d.doc_id, None)).collect();
    let applied = apply_incoming(&mut workspace, echoes, None);
    assert_eq!(applied.changed, Parts::NONE);
    assert!(outgoing(&workspace).is_empty());
    assert_eq!(status(&workspace).cursor.as_deref(), Some("c1"));
}

#[test]
fn a_change_elsewhere_replaces_or_removes_what_this_device_didnt_change() {
    let mut workspace = linked();
    workspace.sessions.push(session("s1", "1", json!([])));
    workspace.work_log_entries.push(entry("w1", 5.0));
    workspace.work_log_mappings.push(mapping("p", "task_a"));
    workspace
        .records
        .insert("dailyGoal".into(), json!({ "n": 1 }));
    agree(&mut workspace);

    let mut renamed = session("s1", "1", json!([]));
    renamed.notes = Some("there".into());
    apply_incoming(
        &mut workspace,
        vec![
            incoming("session~s1", session_json(&renamed)),
            incoming(
                "worklog~w1",
                Some(serde_json::to_string(&entry("w1", 9.0)).unwrap()),
            ),
            incoming(
                "mapping~p",
                Some(serde_json::to_string(&mapping("p", "task_b")).unwrap()),
            ),
            incoming("record~dailyGoal", None),
        ],
        None,
    );
    assert_eq!(workspace.sessions[0].notes.as_deref(), Some("there"));
    assert_eq!(workspace.work_log_entries[0].time_in_minutes, Some(9.0));
    assert_eq!(workspace.work_log_mappings[0].task_id, "task_b");
    assert!(!workspace.records.contains_key("dailyGoal"));
    assert!(outgoing(&workspace).is_empty());

    apply_incoming(
        &mut workspace,
        vec![
            incoming("session~s1", None),
            incoming("worklog~w1", None),
            incoming("mapping~p", None),
        ],
        None,
    );
    assert!(workspace.sessions.is_empty());
    assert!(workspace.work_log_entries.is_empty());
    assert!(workspace.work_log_mappings.is_empty());
}

#[test]
fn new_sessions_go_in_creation_order_and_entries_at_the_end() {
    let mut workspace = linked();
    workspace
        .sessions
        .push(session("b", "2026-11-02", json!([])));
    workspace.work_log_entries.push(entry("w1", 1.0));
    workspace.work_log_mappings.push(mapping("p1", "t"));
    let doc = |s: &TaskSession| incoming(&doc_id(Kind::Session, &s.id), session_json(s));
    apply_incoming(
        &mut workspace,
        vec![
            doc(&session("c", "2026-11-03", json!([]))),
            doc(&session("a", "2026-11-01", json!([]))),
            incoming(
                "worklog~w2",
                Some(serde_json::to_string(&entry("w2", 2.0)).unwrap()),
            ),
            incoming(
                "mapping~p2",
                Some(serde_json::to_string(&mapping("p2", "t")).unwrap()),
            ),
        ],
        None,
    );
    let ids: Vec<&str> = workspace.sessions.iter().map(|s| s.id.as_str()).collect();
    assert_eq!(ids, ["a", "b", "c"]);
    assert_eq!(workspace.work_log_entries[1].id, "w2");
    assert_eq!(workspace.work_log_mappings[1].project_id, "p2");
}

#[test]
fn timers_tracked_on_two_devices_in_one_session_both_stay() {
    let mut workspace = linked();
    workspace.sessions.push(session(
        "s1",
        "1",
        json!([timer("t0", "2026-11-01T08:00:00Z", false)]),
    ));
    agree(&mut workspace);

    // Offline here, a timer; there, another, and a note
    workspace.sessions[0]
        .timer_instances
        .push(serde_json::from_value(timer("desk", "2026-11-01T09:00:00Z", false)).unwrap());
    let mut there = session(
        "s1",
        "1",
        json!([
            timer("t0", "2026-11-01T08:00:00Z", false),
            timer("phone", "2026-11-01T10:00:00Z", false)
        ]),
    );
    there.notes = Some("from the phone".into());
    let applied = apply_incoming(
        &mut workspace,
        vec![incoming("session~s1", session_json(&there))],
        None,
    );
    assert_eq!(applied.summary.merged, 1);
    let merged = &workspace.sessions[0];
    let ids: Vec<&str> = merged
        .timer_instances
        .iter()
        .map(|i| i.id.as_str())
        .collect();
    assert_eq!(ids, ["t0", "desk", "phone"]);
    assert_eq!(merged.total_duration, 3000);
    assert_eq!(merged.notes.as_deref(), Some("from the phone"));
    // The merge goes out, over what's in the cloud now
    let out = outgoing(&workspace);
    assert_eq!(out.len(), 1);
    assert_eq!(
        serde_json::from_str::<TaskSession>(out[0].json.as_ref().unwrap()).unwrap(),
        *merged
    );
}

#[test]
fn records_changed_on_both_sides_merge_item_by_item_and_a_change_beats_a_removal() {
    let mut workspace = linked();
    workspace
        .records
        .insert(TASKS_RECORD_KEY.into(), json!([{ "id": "a", "name": "A" }]));
    workspace
        .records
        .insert("withdrawals".into(), json!([{ "id": "w" }]));
    workspace.sessions.push(session("s1", "1", json!([])));
    agree(&mut workspace);

    workspace.records.insert(
        TASKS_RECORD_KEY.into(),
        json!([{ "id": "a", "name": "A" }, { "id": "b", "name": "B" }]),
    );
    workspace.records.remove("withdrawals");
    workspace.sessions[0].notes = Some("here".into());
    let applied = apply_incoming(
        &mut workspace,
        vec![
            incoming(
                "record~predefinedTasks",
                Some(r#"[{"id":"a","name":"A"},{"id":"c","name":"C"}]"#.into()),
            ),
            incoming(
                "record~withdrawals",
                Some(r#"[{"id":"w","amountCents":5}]"#.into()),
            ),
            incoming("session~s1", None),
        ],
        None,
    );
    assert_eq!(applied.summary.merged, 3);
    assert_eq!(applied.records, ["predefinedTasks", "withdrawals"]);
    assert_eq!(
        workspace.records[TASKS_RECORD_KEY],
        json!([{ "id": "a", "name": "A" }, { "id": "b", "name": "B" }, { "id": "c", "name": "C" }])
    );
    assert_eq!(
        workspace.records["withdrawals"],
        json!([{ "id": "w", "amountCents": 5 }])
    );
    // Edited here, deleted there: it stays, and goes back up
    assert_eq!(workspace.sessions[0].notes.as_deref(), Some("here"));
    let out: Vec<String> = outgoing(&workspace).into_iter().map(|d| d.doc_id).collect();
    assert_eq!(out, ["record~predefinedTasks", "session~s1"]);
}

#[test]
fn the_goal_histories_merge_by_day() {
    for key in ["dailyGoalAchievements", "weeklyGoalAchievements"] {
        let mut workspace = linked();
        workspace
            .records
            .insert(key.into(), json!([{ "date": "d1", "id": "x" }]));
        agree(&mut workspace);
        workspace
            .records
            .insert(key.into(), json!([{ "date": "d1", "id": "y" }]));
        apply_incoming(
            &mut workspace,
            vec![incoming(
                &format!("record~{key}"),
                Some(r#"[{"date":"d1","id":"x"},{"date":"d2","id":"z"}]"#.into()),
            )],
            None,
        );
        assert_eq!(
            workspace.records[key],
            json!([{ "date": "d1", "id": "y" }, { "date": "d2", "id": "z" }]),
            "{key}"
        );
    }
}

#[test]
fn the_first_sync_joins_what_both_sides_have() {
    let mut workspace = linked();
    workspace
        .records
        .insert(TASKS_RECORD_KEY.into(), json!([{ "id": "here" }]));
    apply_incoming(
        &mut workspace,
        vec![incoming(
            "record~predefinedTasks",
            Some(r#"[{"id":"there"}]"#.into()),
        )],
        None,
    );
    assert_eq!(
        workspace.records[TASKS_RECORD_KEY],
        json!([{ "id": "here" }, { "id": "there" }])
    );
    assert_eq!(outgoing(&workspace).len(), 1);
}

#[test]
fn unreadable_foreign_and_newer_documents_are_left_alone() {
    let mut workspace = linked();
    workspace.sessions.push(session("s1", "1", json!([])));
    let newer = IncomingDoc {
        schema: SYNC_SCHEMA + 1,
        ..incoming("session~s1", Some("{}".into()))
    };
    let applied = apply_incoming(
        &mut workspace,
        vec![
            incoming("nonsense", Some("{}".into())),
            incoming("session~s2", Some("not json".into())),
            incoming(
                "session~s3",
                session_json(&session("other", "1", json!([]))),
            ),
            incoming("worklog~w", Some("{}".into())),
            incoming(
                "mapping~p",
                Some(serde_json::to_string(&mapping("q", "t")).unwrap()),
            ),
            incoming("record~dailyGoal", Some("null".into())),
            newer,
        ],
        None,
    );
    assert_eq!(
        applied.summary,
        SyncApplied {
            applied: 0,
            merged: 0,
            skipped: 6,
            held: 1
        }
    );
    assert_eq!(applied.changed, Parts::NONE);
    // A held document isn't written over or deleted from here
    assert!(outgoing(&workspace).is_empty());
    workspace.sync.baseline.insert(
        "session~s1".into(),
        Synced::of(Some("{}"), Some("{}".into())),
    );
    workspace.sessions.clear();
    assert!(outgoing(&workspace).is_empty());
    assert_eq!(status(&workspace).held, 1);

    // Once readable it's taken, and no longer held
    apply_incoming(&mut workspace, vec![incoming("session~s1", None)], None);
    assert_eq!(status(&workspace).held, 0);
}

#[test]
fn a_newer_schema_reads_everything_again() {
    let mut workspace = linked();
    workspace.sync.cursor = Some("c9".into());
    workspace.sync.held.insert("session~x".into());
    workspace.sync.schema = SYNC_SCHEMA - 1;
    assert_eq!(status(&workspace).cursor, None);
    apply_incoming(&mut workspace, vec![], Some("c1".into()));
    assert_eq!(workspace.sync.schema, SYNC_SCHEMA);
    assert!(workspace.sync.held.is_empty());
    assert_eq!(status(&workspace).cursor.as_deref(), Some("c1"));
}

#[test]
fn incoming_running_timers_settle_and_tasks_are_followed() {
    let mut workspace = linked();
    workspace.records.insert(
        TASKS_RECORD_KEY.into(),
        json!([{ "id": "task_a", "name": "Renamed", "hourlyRate": 20, "createdAt": "x", "updatedAt": "x" }]),
    );
    let mut here = session(
        "here",
        "1",
        json!([timer("h", "2026-11-01T09:00:00Z", true)]),
    );
    here.is_active = true;
    workspace.sessions.push(here);
    agree(&mut workspace);

    let mut there = session(
        "there",
        "2",
        json!([timer("p", "2026-11-01T10:00:00Z", true)]),
    );
    there.is_active = true;
    let applied = apply_incoming(
        &mut workspace,
        vec![incoming("session~there", session_json(&there))],
        None,
    );
    assert_eq!(applied.changed, Parts::SESSIONS);
    assert!(!workspace.sessions[0].is_active);
    assert!(!workspace.sessions[0].timer_instances[0].is_running);
    assert!(workspace.sessions[1].timer_instances[0].is_running);
    // The new session took the task's name, and both go out
    assert_eq!(workspace.sessions[1].task_name, "Renamed");
    assert_eq!(outgoing(&workspace).len(), 2);
}

#[test]
fn linking_makes_an_id_once_and_claims_the_running_timers() {
    let mut workspace = Workspace::default();
    let mut running = session(
        "s",
        "1",
        json!([
            timer("r", "2026-11-01T09:00:00Z", true),
            timer("f", "2026-11-01T08:00:00Z", false)
        ]),
    );
    running.timer_instances[0].running_on = None;
    workspace.sessions.push(running);
    workspace.sync.cursor = Some("old".into());
    let account = SyncAccount {
        uid: "u".into(),
        epoch: 3,
    };
    let account_uid = account.uid.clone();
    assert!(link(&mut workspace, account.clone()));
    let device = workspace.sync.device_id.clone();
    assert_eq!(device.len(), 36);
    let timers = &workspace.sessions[0].timer_instances;
    assert_eq!(timers[0].running_on.as_ref(), Some(&device));
    assert_eq!(timers[1].running_on, None);
    assert_eq!(workspace.sync.cursor, None);
    assert_eq!(workspace.sync.account, Some(account.clone()));

    // Again: the same id, nothing more to claim
    assert!(!link(&mut workspace, account));
    assert_eq!(workspace.sync.device_id, device);

    unlink(&mut workspace);
    let unlinked = SyncState {
        device_id: device,
        previous_uid: Some(account_uid.clone()),
        ..SyncState::default()
    };
    assert_eq!(workspace.sync, unlinked);
    assert_eq!(status(&workspace).previous_uid, Some(account_uid));

    // Stopping again keeps the account it last synced with
    unlink(&mut workspace);
    assert_eq!(workspace.sync, unlinked);

    // Linking (again, or elsewhere) forgets it
    link(
        &mut workspace,
        SyncAccount {
            uid: "other".into(),
            epoch: 1,
        },
    );
    assert_eq!(workspace.sync.previous_uid, None);
}

#[test]
fn started_timers_are_claimed_once_the_device_has_an_id() {
    let mut workspace = Workspace::default();
    workspace.sessions.push(session(
        "s",
        "1",
        json!([timer("r", "2026-11-01T09:00:00Z", true)]),
    ));
    assert!(!claim_timers(&mut workspace, &["r"]));
    workspace.sync.device_id = "dev".into();
    assert!(claim_timers(&mut workspace, &["r", "missing"]));
    assert_eq!(
        workspace.sessions[0].timer_instances[0]
            .running_on
            .as_deref(),
        Some("dev")
    );
    assert!(!claim_timers(&mut workspace, &["r"]));
}

/// What the client would write from `take_outgoing`, coming back.
fn echoes(docs: &[OutgoingDoc]) -> Vec<IncomingDoc> {
    docs.iter()
        .map(|doc| incoming(&doc.doc_id, doc.json.clone()))
        .collect()
}

#[test]
fn an_undo_before_this_devices_own_write_comes_back_stays_undone() {
    let mut workspace = linked();
    let kept = session(
        "s1",
        "1",
        json!([timer("t1", "2026-11-01T09:00:00Z", false)]),
    );
    workspace.sessions.push(kept.clone());
    workspace.records.insert(
        TASKS_RECORD_KEY.into(),
        json!([{ "id": "a", "star": false }]),
    );
    agree(&mut workspace);

    // A timer deleted and a task starred: both go out
    workspace.sessions[0].timer_instances.clear();
    workspace.records.insert(
        TASKS_RECORD_KEY.into(),
        json!([{ "id": "a", "star": true }]),
    );
    let (sent, noted) = take_outgoing(&mut workspace);
    assert!(noted);
    assert_eq!(sent.len(), 2);

    // Both undone before the writes come back
    workspace.sessions[0] = kept.clone();
    workspace.records.insert(
        TASKS_RECORD_KEY.into(),
        json!([{ "id": "a", "star": false }]),
    );
    assert!(outgoing(&workspace).is_empty());

    let applied = apply_incoming(&mut workspace, echoes(&sent), None);
    assert_eq!(applied.summary, SyncApplied::default());
    assert_eq!(applied.changed, Parts::NONE);
    assert_eq!(workspace.sessions, [kept]);
    assert_eq!(
        workspace.records[TASKS_RECORD_KEY],
        json!([{ "id": "a", "star": false }])
    );
    assert!(workspace.sync.sent.is_empty());

    // The cloud has the deletion and the star: the undo goes out after them
    let (undo, noted) = take_outgoing(&mut workspace);
    assert!(noted);
    assert_eq!(
        undo.iter().map(|d| d.doc_id.as_str()).collect::<Vec<_>>(),
        ["record~predefinedTasks", "session~s1"]
    );
    apply_incoming(&mut workspace, echoes(&undo), None);
    assert!(outgoing(&workspace).is_empty());
    assert!(workspace.sync.sent.is_empty());
}

#[test]
fn what_was_added_then_removed_before_its_write_comes_back_stays_removed() {
    let mut workspace = linked();
    workspace.sessions.push(session("s1", "1", json!([])));
    let (added, _) = take_outgoing(&mut workspace);

    // Removed again (an Undo): nothing to send, the cloud never agreed on it
    workspace.sessions.clear();
    assert!(outgoing(&workspace).is_empty());

    let applied = apply_incoming(&mut workspace, echoes(&added), None);
    assert_eq!(applied.changed, Parts::NONE);
    assert!(workspace.sessions.is_empty());
    // Now the cloud has it, so its deletion goes out
    let (out, _) = take_outgoing(&mut workspace);
    assert_eq!(
        out.iter()
            .map(|d| (d.doc_id.as_str(), d.json.is_none()))
            .collect::<Vec<_>>(),
        [("session~s1", true)]
    );

    // And a deletion undone before it comes back: the session goes out again
    apply_incoming(&mut workspace, echoes(&out), None);
    workspace.sessions.push(session("s1", "1", json!([])));
    agree(&mut workspace);
    workspace.sessions.clear();
    let (gone, _) = take_outgoing(&mut workspace);
    workspace.sessions.push(session("s1", "1", json!([])));
    assert!(outgoing(&workspace).is_empty());
    apply_incoming(&mut workspace, echoes(&gone), None);
    assert_eq!(workspace.sessions.len(), 1);
    assert_eq!(outgoing(&workspace).len(), 1);
}

#[test]
fn each_write_in_flight_is_known_when_it_comes_back_whatever_came_of_the_others() {
    let goal = |target: u32| json!({ "targetAmount": target });
    let mut workspace = linked();
    workspace.records.insert("dailyGoal".into(), goal(10));
    agree(&mut workspace);

    workspace.records.insert("dailyGoal".into(), goal(20));
    let (first, _) = take_outgoing(&mut workspace);
    // Handed out again while it's on its way: nothing new to remember
    assert_eq!(take_outgoing(&mut workspace), (first.clone(), false));
    workspace.records.insert("dailyGoal".into(), goal(30));
    let (second, _) = take_outgoing(&mut workspace);
    workspace.records.insert("dailyGoal".into(), goal(10));
    assert_eq!(workspace.sync.sent["record~dailyGoal"].len(), 2);

    // Each comes back in turn: neither is taken for a change from elsewhere
    apply_incoming(&mut workspace, echoes(&first), None);
    assert_eq!(workspace.records["dailyGoal"], goal(10));
    assert_eq!(workspace.sync.sent["record~dailyGoal"].len(), 1);
    apply_incoming(&mut workspace, echoes(&second), None);
    assert_eq!(workspace.records["dailyGoal"], goal(10));
    assert!(workspace.sync.sent.is_empty());
    assert_eq!(outgoing(&workspace).len(), 1);

    // Only the last comes back (the cloud's listener skipped the first): the
    // ones before it are done with too
    agree(&mut workspace);
    workspace.records.insert("dailyGoal".into(), goal(20));
    take_outgoing(&mut workspace);
    workspace.records.insert("dailyGoal".into(), goal(30));
    let (last, _) = take_outgoing(&mut workspace);
    workspace.records.insert("dailyGoal".into(), goal(10));
    apply_incoming(&mut workspace, echoes(&last), None);
    assert_eq!(workspace.records["dailyGoal"], goal(10));
    assert!(workspace.sync.sent.is_empty());

    // What this device didn't hand out is a change from elsewhere, as ever
    agree(&mut workspace);
    let applied = apply_incoming(
        &mut workspace,
        vec![incoming("record~dailyGoal", Some(goal(40).to_string()))],
        None,
    );
    assert_eq!(applied.summary.applied, 1);
    assert_eq!(workspace.records["dailyGoal"], goal(40));

    // Also while a write of this device's is on its way: that one is still
    // known when it comes back after it
    workspace.records.insert("dailyGoal".into(), goal(50));
    let (mine, _) = take_outgoing(&mut workspace);
    let applied = apply_incoming(
        &mut workspace,
        vec![incoming("record~dailyGoal", Some(goal(60).to_string()))],
        None,
    );
    assert_eq!(applied.summary.merged, 1);
    assert_eq!(workspace.records["dailyGoal"], goal(50));
    assert_eq!(workspace.sync.sent["record~dailyGoal"].len(), 1);
    apply_incoming(&mut workspace, echoes(&mine), None);
    assert!(workspace.sync.sent.is_empty());
    assert!(outgoing(&workspace).is_empty());
}

#[test]
fn writes_in_flight_are_forgotten_with_the_account_and_never_pile_up() {
    let mut workspace = linked();
    for target in 0..(SENT_KEPT as u32 + 5) {
        workspace
            .records
            .insert("dailyGoal".into(), json!({ "targetAmount": target }));
        take_outgoing(&mut workspace);
    }
    let kept = &workspace.sync.sent["record~dailyGoal"];
    assert_eq!(kept.len(), SENT_KEPT);
    assert_eq!(
        kept.last().map(String::as_str),
        Some(hash(&json!({ "targetAmount": SENT_KEPT as u32 + 4 }).to_string()).as_str())
    );

    unlink(&mut workspace);
    assert!(workspace.sync.sent.is_empty());
    assert_eq!(take_outgoing(&mut workspace), (Vec::new(), false));

    link(
        &mut workspace,
        SyncAccount {
            uid: "u1".into(),
            epoch: 2,
        },
    );
    assert!(workspace.sync.sent.is_empty());
}

#[test]
fn a_write_names_the_copies_it_may_replace() {
    let mut workspace = linked();
    workspace.records.insert("dailyGoal".into(), json!(1));
    let first = hash("1");

    // New to the cloud: nothing may be there but this device's own write
    assert_eq!(outgoing(&workspace)[0].expects, Vec::<String>::new());
    let (docs, _) = take_outgoing(&mut workspace);
    assert_eq!(docs[0].expects, std::slice::from_ref(&first));
    // Asked again, the same
    let (docs, noted) = take_outgoing(&mut workspace);
    assert!(!noted);
    assert_eq!(docs[0].expects, std::slice::from_ref(&first));

    // Changed before that write came back: the cloud has the copy last
    // agreed on (none here), or that write
    workspace.records.insert("dailyGoal".into(), json!(2));
    let (docs, _) = take_outgoing(&mut workspace);
    assert_eq!(docs[0].expects, [first.clone(), hash("2")]);

    // Agreed with the cloud, then changed: the agreed copy, or the new write
    agree(&mut workspace);
    workspace.records.insert("dailyGoal".into(), json!(3));
    assert_eq!(outgoing(&workspace)[0].expects, [hash("2")]);
    let (docs, _) = take_outgoing(&mut workspace);
    assert_eq!(docs[0].expects, [hash("2"), hash("3")]);

    // A deletion replaces the agreed copy too, and a document the cloud
    // deleted is expected deleted
    agree(&mut workspace);
    workspace.records.remove("dailyGoal");
    let out = outgoing(&workspace);
    assert_eq!(
        (out[0].json.as_ref(), &out[0].expects),
        (None, &vec![hash("3")])
    );
    agree(&mut workspace);
    workspace.records.insert("dailyGoal".into(), json!(4));
    assert_eq!(outgoing(&workspace)[0].expects, [String::new()]);
}

#[test]
fn the_agreed_hash_is_the_clouds_however_this_device_writes_the_entity() {
    let mut workspace = linked();
    // Written by another TaskMint, its own way: spaces, another key order
    let theirs = r#"{ "targetAmount": 5,  "note": "x" }"#;
    apply_incoming(
        &mut workspace,
        vec![incoming("record~dailyGoal", Some(theirs.into()))],
        None,
    );
    workspace
        .records
        .insert("dailyGoal".into(), json!({ "targetAmount": 6 }));
    assert_eq!(outgoing(&workspace)[0].expects, [hash(theirs)]);
}

#[test]
fn a_device_that_was_behind_keeps_the_timers_another_started_meanwhile() {
    // The phone and the cloud agree on the day's session, one timer running
    let mut phone = linked();
    phone.sessions.push(session(
        "s1",
        "1",
        json!([timer("first", "2026-11-01T08:00:00Z", true)]),
    ));
    agree(&mut phone);
    let agreed = phone.sync.baseline["session~s1"].hash.clone();

    // With TaskMint closed, the timer is stopped from the phone's notification
    phone.sessions[0].timer_instances[0] =
        serde_json::from_value(timer("first", "2026-11-01T08:00:00Z", false)).unwrap();

    // Meanwhile the desktop stopped it too and started two more, one running
    let desktop = session(
        "s1",
        "1",
        json!([
            timer("first", "2026-11-01T08:00:00Z", false),
            timer("second", "2026-11-01T09:00:00Z", false),
            timer("third", "2026-11-01T10:00:00Z", true)
        ]),
    );
    let cloud = session_json(&desktop);

    // Opened again, the phone's write expects the copy it last saw; the cloud
    // has the desktop's, so the write is refused and that copy comes in
    let (docs, _) = take_outgoing(&mut phone);
    assert!(docs[0].expects.contains(&agreed));
    assert!(!docs[0].expects.contains(&hash(cloud.as_ref().unwrap())));
    let applied = apply_incoming(
        &mut phone,
        vec![incoming("session~s1", cloud.clone())],
        None,
    );
    assert_eq!(applied.summary.merged, 1);

    let timers = &phone.sessions[0].timer_instances;
    let ids: Vec<&str> = timers.iter().map(|i| i.id.as_str()).collect();
    assert_eq!(ids, ["first", "second", "third"]);
    assert!(timers[2].is_running);
    // What the phone sends now may replace the desktop's copy, if it differs
    for doc in take_outgoing(&mut phone).0 {
        assert!(doc.expects.contains(&hash(cloud.as_ref().unwrap())));
    }
}
