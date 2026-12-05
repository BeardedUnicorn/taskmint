//! The Platform the app runs on: Tauri's window, dialogs, opener,
//! notifications, tray and updater. It needs a real UI session, so the coverage
//! policy leaves it to the manual QA checklist: keep it to calls, with any
//! decision made in the code that uses it.
//!
//! The tray, the folder picker and the updater exist only on a desktop. On
//! Android and iOS `mobile::DesktopParts` stands in for them and reports
//! each one missing: there's then no tray (tray::start), and the webview
//! leaves out the features that need the others (apps/desktop/src/tauriBackend.ts).
//!
//! The Save and Open dialogs pick a path on a desktop, and on Android a
//! document (a content:// address) that the fs plugin opens for the app.

use super::{
    AvailableUpdate, Channel, DownloadEvent, PickedFile, Platform, SaveDialog,
    ScheduledNotification, ShownNotification, WithdrawalNotice,
};
use crate::app_menu::model::{Action, AppMenu};
use crate::timer_notice::TimerNotice;
use crate::tray::model::{TrayMenu, TrayStatus, TrayText};
use serde_json::Value;
use std::fs::File;
use std::path::{Path, PathBuf};
use taskmint_core::shell::MenuCommand;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_plugin_notification::{NotificationBuilder, NotificationExt};
use tauri_plugin_opener::OpenerExt;

#[cfg(desktop)]
use desktop::DesktopParts;
#[cfg(mobile)]
use mobile::DesktopParts;

/// The system sound a notification plays when sound is on (Android plays
/// its default for a name it has no sound for).
const SOUND: &str = if cfg!(target_os = "macos") {
    "Glass"
} else if cfg!(target_os = "linux") {
    "message-new-instant"
} else {
    "Default"
};

pub struct TauriPlatform {
    app: AppHandle,
    desktop: DesktopParts,
}

impl TauriPlatform {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            desktop: DesktopParts::default(),
        }
    }
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// What a dialog picked: a path, or a document's address.
fn picked(file: FilePath) -> PickedFile {
    match file {
        FilePath::Path(path) => PickedFile::Path(path),
        FilePath::Url(url) => PickedFile::Document(url),
    }
}

/// Opens a picked file to write (emptied first) or to read. A desktop's
/// dialogs only pick paths.
#[cfg(desktop)]
fn open_picked_file(_app: &AppHandle, file: &PickedFile, write: bool) -> std::io::Result<File> {
    match file {
        PickedFile::Path(path) if write => File::create(path),
        PickedFile::Path(path) => File::open(path),
        PickedFile::Document(url) => Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            format!("{} isn't a file on this computer", url),
        )),
    }
}

/// Opens a picked file to write (emptied first) or to read: the fs plugin
/// asks the system for a document's file.
#[cfg(mobile)]
fn open_picked_file(app: &AppHandle, file: &PickedFile, write: bool) -> std::io::Result<File> {
    use tauri_plugin_fs::{FsExt, OpenOptions};
    let path = match file {
        PickedFile::Path(path) => FilePath::Path(path.clone()),
        PickedFile::Document(url) => FilePath::Url(url.clone()),
    };
    let mut options = OpenOptions::new();
    match write {
        true => options.write(true).create(true).truncate(true),
        false => options.read(true),
    };
    app.fs().open(path, options)
}

/// Android's id for each channel (its name and description are in
/// create_channels). The running timer's notification isn't the plugin's on
/// Android, and its channel is TimerNotice.kt's to make and name.
#[cfg(target_os = "android")]
fn channel_id(channel: Channel) -> &'static str {
    match channel {
        Channel::Timer => "timer",
        Channel::Reminders => "reminders",
        Channel::Activity => "activity",
    }
}

/// Puts a notification in its channel (Android's; a desktop has none) and
/// says what tapping it opens, which the tap reports back (app.rs). On
/// Android it also gets the leaf for its icon, tinted the brand green, in
/// place of the system's "i" (the plugin's config can't name one: its Rust
/// side takes no config, and fails the app's start on any).
fn routed<R: tauri::Runtime>(
    builder: NotificationBuilder<R>,
    _channel: Channel,
    opens: Option<MenuCommand>,
) -> NotificationBuilder<R> {
    #[cfg(target_os = "android")]
    let builder = builder
        .channel_id(channel_id(_channel))
        .icon("ic_stat_taskmint")
        .icon_color("#65D6A1");
    match opens {
        Some(command) => builder.extra(OPENS, command),
        None => builder,
    }
}

/// The key of the notification's extra data that says what tapping it opens.
pub const OPENS: &str = "opens";

/// Tells the notification plugin the desktop notifications' buttons, the
/// first time one is shown (it keeps them for the app's run). Each is a
/// type of its own: one action shows as a button.
#[cfg(desktop)]
fn add_notification_buttons(app: &AppHandle) {
    use crate::platform::NotificationButton;
    use tauri_plugin_notification::{Action as Button, ActionType as Buttons};
    static ADDED: std::sync::Once = std::sync::Once::new();
    ADDED.call_once(|| {
        let types = NotificationButton::all()
            .into_iter()
            .map(|button| {
                Buttons::builder(button.id())
                    .actions(vec![Button::builder(button.id(), button.label()).build()])
                    .build()
            })
            .collect();
        if let Err(e) = app.notification().register_action_types(types) {
            log::error!("Failed to add the notifications' buttons: {}", e);
        }
    });
}

/// Creates TaskMint's channels, which the phone's settings list under the
/// app: the system drops a notification for a channel that doesn't exist.
/// (The running timer's is made with its notification: TimerNotice.kt.)
/// Also deletes the notification plugin's own "Default" channel, which
/// nothing uses; the plugin makes it again each time the app starts, so this
/// runs once per start, after the plugin has (prepare_notifications).
#[cfg(target_os = "android")]
fn create_channels(app: &AppHandle) {
    use tauri_plugin_notification::{Channel as Group, Importance};
    let groups = [
        Group::builder(channel_id(Channel::Reminders), "Reminders")
            .description("Withdrawals, your daily goal and summary, and a timer left running")
            .importance(Importance::High)
            .vibration(true)
            .build(),
        Group::builder(channel_id(Channel::Activity), "Activity")
            .description("Work logs captured, backups and errors")
            .importance(Importance::Default)
            .build(),
    ];
    for group in groups {
        if let Err(e) = app.notification().create_channel(group) {
            log::error!("Failed to create a notification channel: {}", e);
        }
    }
    if let Err(e) = app.notification().delete_channel("default") {
        log::error!("Failed to delete the default notification channel: {}", e);
    }
}

/// A widget's or the notification's button, pressed with or without the app
/// running (gen/android: Headless.kt, called by WidgetAction.kt off the main
/// thread): runs `action` on the data in `data_dir` and gives headless::run's
/// reply. Null when it couldn't be run at all, which the phone takes as not
/// done.
#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_taskmint_android_Headless_act<'local>(
    mut env: jni::JNIEnv<'local>,
    _class: jni::objects::JClass<'local>,
    data_dir: jni::objects::JString<'local>,
    action: jni::objects::JString<'local>,
) -> jni::sys::jstring {
    let mut text = |value: &jni::objects::JString<'local>| -> Option<String> {
        env.get_string(value).ok().map(Into::into)
    };
    let reply = match (text(&data_dir), text(&action)) {
        // A panic mustn't cross into the JVM
        (Some(data_dir), Some(action)) => {
            std::panic::catch_unwind(|| crate::headless::run(PathBuf::from(data_dir), &action)).ok()
        }
        _ => None,
    };
    reply
        .and_then(|reply| env.new_string(reply).ok())
        .map_or(std::ptr::null_mut(), |reply| reply.into_raw())
}

/// A button's change, synced with the cloud with the app closed (gen/android:
/// Headless.kt, called by TimerSync.kt's job): reads the cloud and runs
/// `action` first when there's one ("" for none), as the account `link`
/// (JSON) names, signed in with `id_token`, and gives headless::cloud::run's
/// reply. Null when it couldn't be run at all.
#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_taskmint_android_Headless_sync<'local>(
    mut env: jni::JNIEnv<'local>,
    _class: jni::objects::JClass<'local>,
    data_dir: jni::objects::JString<'local>,
    link: jni::objects::JString<'local>,
    id_token: jni::objects::JString<'local>,
    action: jni::objects::JString<'local>,
) -> jni::sys::jstring {
    let mut text = |value: &jni::objects::JString<'local>| -> Option<String> {
        env.get_string(value).ok().map(Into::into)
    };
    let reply = match (text(&data_dir), text(&link), text(&id_token), text(&action)) {
        // A panic mustn't cross into the JVM
        (Some(data_dir), Some(link), Some(id_token), Some(action)) => {
            std::panic::catch_unwind(|| {
                let action = Some(action.as_str()).filter(|action| !action.is_empty());
                crate::headless::cloud::run(PathBuf::from(data_dir), &link, &id_token, action)
            })
            .ok()
        }
        _ => None,
    };
    reply
        .and_then(|reply| env.new_string(reply).ok())
        .map_or(std::ptr::null_mut(), |reply| reply.into_raw())
}

/// What RemindersPlugin's setTimerNotice takes (gen/android:
/// TimerNotice.kt).
#[cfg(target_os = "android")]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TimerNoticeArgs<'a> {
    task: &'a str,
    counting_from_ms: Option<i64>,
}

/// The running timer's notification on Android: TaskMint's own (gen/android:
/// TimerNotice.kt), which can be a Live Update, as the notification plugin's
/// can't. Showing it again replaces it in place.
#[cfg(target_os = "android")]
fn set_os_timer_notice(app: &AppHandle, notice: Option<&TimerNotice>) -> Result<(), String> {
    let plugin = &app.state::<Reminders>().0;
    let Some(notice) = notice else {
        return plugin
            .run_mobile_plugin::<()>("clearTimerNotice", serde_json::json!({}))
            .map_err(text);
    };
    let args = TimerNoticeArgs {
        task: &notice.task_name,
        counting_from_ms: notice.counting_from.map(|from| from.timestamp_millis()),
    };
    plugin
        .run_mobile_plugin::<()>("setTimerNotice", args)
        .map_err(text)
}

/// The running timer's notification on an iPhone: its task, the system's
/// clock counting up while it runs, and its buttons. Showing it again
/// replaces it in place.
#[cfg(target_os = "ios")]
fn set_os_timer_notice(app: &AppHandle, notice: Option<&TimerNotice>) -> Result<(), String> {
    use crate::timer_notice::TIMER_NOTICE_ID;
    let Some(notice) = notice else {
        return app
            .notification()
            .remove_active(vec![TIMER_NOTICE_ID])
            .map_err(text);
    };
    add_timer_buttons(app);
    let buttons = match notice.is_paused() {
        true => PAUSED_BUTTONS,
        false => RUNNING_BUTTONS,
    };
    let builder = app
        .notification()
        .builder()
        .id(TIMER_NOTICE_ID)
        .title(&notice.task_name)
        .body(&notice.text)
        // Shown expanded too (see notify)
        .large_body(&notice.text)
        .ongoing()
        .action_type_id(buttons);
    let mut builder = routed(builder, Channel::Timer, None);
    if let Some(from) = notice.counting_from {
        builder = builder.when(from.timestamp_millis()).uses_chronometer();
    }
    builder.show().map_err(text)
}

/// A desktop has the tray instead.
#[cfg(desktop)]
fn set_os_timer_notice(_app: &AppHandle, _notice: Option<&TimerNotice>) -> Result<(), String> {
    Ok(())
}

/// The running timer's buttons (and a paused one's), by the id the
/// notification names them with.
#[cfg(target_os = "ios")]
const RUNNING_BUTTONS: &str = "timer-running";
#[cfg(target_os = "ios")]
const PAUSED_BUTTONS: &str = "timer-paused";

/// Tells the system the timer notification's buttons, the first time it's
/// shown (the plugin keeps them for the app's run).
#[cfg(target_os = "ios")]
fn add_timer_buttons(app: &AppHandle) {
    use crate::timer_notice::{PAUSE, RESUME, STOP, SWITCH};
    use tauri_plugin_notification::{Action as Button, ActionType as Buttons};
    static ADDED: std::sync::Once = std::sync::Once::new();
    ADDED.call_once(|| {
        let buttons = |id: &str, first: Button| {
            Buttons::builder(id)
                .actions(vec![
                    first,
                    Button::builder(SWITCH, "Switch task").build(),
                    Button::builder(STOP, "Stop").build(),
                ])
                .build()
        };
        let types = vec![
            buttons(RUNNING_BUTTONS, Button::builder(PAUSE, "Pause").build()),
            buttons(PAUSED_BUTTONS, Button::builder(RESUME, "Resume").build()),
        ];
        if let Err(e) = app.notification().register_action_types(types) {
            log::error!("Failed to add the timer notification's buttons: {}", e);
        }
    });
}

/// The shell's way to TaskMint's own Android notifications: its reminders
/// (gen/android: Reminders.kt), which keep what they set, to set it again
/// after the phone restarts (the notification plugin's alarms are lost
/// then), and the running timer's (TimerNotice.kt).
#[cfg(target_os = "android")]
struct Reminders(tauri::plugin::PluginHandle<tauri::Wry>);

/// Registers the reminders' Kotlin side (RemindersPlugin) with the webview.
#[cfg(target_os = "android")]
pub fn reminders_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("taskmint-reminders")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.taskmint.android", "RemindersPlugin")?;
            app.manage(Reminders(handle));
            Ok(())
        })
        .build()
}

/// What RemindersPlugin.setReminder takes.
#[cfg(target_os = "android")]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Reminder<'a> {
    id: i32,
    at_ms: i64,
    title: &'a str,
    body: &'a str,
    channel: &'a str,
}

/// A phone's alarm: the system shows the notification at its time, with the
/// app closed, in Doze too, and after a restart. It looks as `routed` makes
/// the plugin's, and a tap opens what its id says.
#[cfg(target_os = "android")]
fn schedule_os_notification(
    app: &AppHandle,
    scheduled: &ScheduledNotification,
) -> Result<(), String> {
    // The one an older TaskMint set through the notification plugin
    app.notification()
        .cancel(vec![scheduled.id])
        .map_err(text)?;
    let reminder = Reminder {
        id: scheduled.id,
        at_ms: scheduled.at.timestamp_millis(),
        title: &scheduled.title,
        body: &scheduled.body,
        channel: channel_id(scheduled.channel),
    };
    app.state::<Reminders>()
        .0
        .run_mobile_plugin::<()>("setReminder", reminder)
        .map_err(text)
}

#[cfg(target_os = "android")]
fn cancel_os_notification(app: &AppHandle, id: i32) -> Result<(), String> {
    app.state::<Reminders>()
        .0
        .run_mobile_plugin::<()>("cancelReminder", serde_json::json!({ "id": id }))
        .map_err(text)?;
    // And one an older TaskMint set through the notification plugin
    app.notification().cancel(vec![id]).map_err(text)
}

/// A phone's alarm: the system shows the notification at its time, with the
/// app closed, and in Doze too.
#[cfg(target_os = "ios")]
fn schedule_os_notification(
    app: &AppHandle,
    scheduled: &ScheduledNotification,
) -> Result<(), String> {
    use tauri_plugin_notification::Schedule;
    let nanos = i128::from(scheduled.at.timestamp_millis()) * 1_000_000;
    let date = time::OffsetDateTime::from_unix_timestamp_nanos(nanos).map_err(text)?;
    let builder = app
        .notification()
        .builder()
        .id(scheduled.id)
        .title(&scheduled.title)
        .body(&scheduled.body)
        // Shown expanded too (see notify)
        .large_body(&scheduled.body)
        .schedule(Schedule::At {
            date,
            repeating: false,
            allow_while_idle: true,
        });
    let mut builder = routed(builder, scheduled.channel, scheduled.opens);
    if scheduled.sound {
        builder = builder.sound(SOUND);
    }
    builder.show().map_err(text)
}

#[cfg(target_os = "ios")]
fn cancel_os_notification(app: &AppHandle, id: i32) -> Result<(), String> {
    app.notification().cancel(vec![id]).map_err(text)
}

/// What RemindersPlugin's setWithdrawalNotice takes (gen/android:
/// WithdrawalNotice.kt).
#[cfg(target_os = "android")]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WithdrawalNoticeArgs<'a> {
    id: i32,
    show_from_ms: i64,
    due_ms: i64,
    upcoming_title: &'a str,
    upcoming_body: &'a str,
    ready_title: &'a str,
    ready_body: &'a str,
    channel: &'a str,
}

/// The persistent notification about the next scheduled withdrawal on
/// Android: TaskMint's own (WithdrawalNotice.kt), which keeps it, its alarms
/// and what it shows, so it changes at its times with the app closed and
/// comes back after a restart.
#[cfg(target_os = "android")]
fn set_os_withdrawal_notice(
    app: &AppHandle,
    notice: Option<&WithdrawalNotice>,
) -> Result<(), String> {
    let plugin = &app.state::<Reminders>().0;
    let Some(notice) = notice else {
        return plugin
            .run_mobile_plugin::<()>("clearWithdrawalNotice", serde_json::json!({}))
            .map_err(text);
    };
    let args = WithdrawalNoticeArgs {
        id: taskmint_core::contract::WITHDRAWAL_NOTICE_ID,
        show_from_ms: notice.show_from_ms,
        due_ms: notice.due_ms,
        upcoming_title: &notice.upcoming.title,
        upcoming_body: &notice.upcoming.body,
        ready_title: &notice.ready.title,
        ready_body: &notice.ready.body,
        channel: channel_id(Channel::Reminders),
    };
    plugin
        .run_mobile_plugin::<()>("setWithdrawalNotice", args)
        .map_err(text)
}

/// Only an Android phone keeps a notification up; there's never one to take
/// down elsewhere.
#[cfg(not(target_os = "android"))]
fn set_os_withdrawal_notice(
    _app: &AppHandle,
    notice: Option<&WithdrawalNotice>,
) -> Result<(), String> {
    match notice {
        Some(_) => Err("Only an Android phone keeps a withdrawal's notification up.".to_string()),
        None => Ok(()),
    }
}

/// A desktop's reminders are timed by the app while it runs, so the system
/// is never asked to set one.
#[cfg(desktop)]
fn schedule_os_notification(
    _app: &AppHandle,
    _scheduled: &ScheduledNotification,
) -> Result<(), String> {
    Err("Scheduled notifications are only set on a phone or tablet.".to_string())
}

/// Nothing is ever set on a desktop, so there's nothing to take back.
#[cfg(desktop)]
fn cancel_os_notification(_app: &AppHandle, _id: i32) -> Result<(), String> {
    Ok(())
}

/// What the window-state plugin keeps of the window: its size, its place
/// and whether it was maximized. Not whether it was showing: closing hides
/// it to the tray, and the next launch still shows it.
#[cfg(desktop)]
pub fn window_state() -> tauri_plugin_window_state::StateFlags {
    use tauri_plugin_window_state::StateFlags;
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED
}

/// Saves the window's size and place now. The plugin saves them when the
/// app quits, but not when an update restarts it or a logout ends it, so
/// they're saved each time the window hides too.
#[cfg(desktop)]
pub fn save_window_state(app: &AppHandle) {
    use tauri_plugin_window_state::AppHandleExt;
    if let Err(e) = app.save_window_state(window_state()) {
        log::error!("Failed to save the window's size and place: {}", e);
    }
}

/// The tray, the folder picker and the updater.
#[cfg(desktop)]
mod desktop {
    use super::text;
    use crate::app_menu::model::{Action, AppMenu, AppMenuItem, Predefined, SubmenuRole};
    use crate::config::{
        ICON_TRAY_FALLBACK, ICON_TRAY_PRIMARY, ICON_TRAY_TEMPLATE, TRAY_TOOLTIP_APP_NAME,
    };
    use crate::platform::{AvailableUpdate, DownloadEvent};
    use crate::tray::model::{TrayItem, TrayMenu, TrayStatus, TraySymbol, TrayText};
    use crate::utils::menu_text;
    use std::collections::HashMap;
    use std::future::Future;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use tauri::image::Image;
    use tauri::menu::{
        IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
    };
    use tauri::tray::{TrayIcon, TrayIconBuilder, TrayIconEvent};
    use tauri::{AppHandle, Manager, Wry};
    use tauri_plugin_dialog::DialogExt;
    use tauri_plugin_updater::{Update, UpdaterExt};

    #[derive(Default)]
    pub struct DesktopParts {
        tray: Mutex<Option<TrayIcon>>,
        /// The tray menu's items whose text can change in place, by id, with
        /// their symbols (where Tauri draws it; macOS keeps its own,
        /// macos_tray.rs).
        #[cfg_attr(target_os = "macos", allow(dead_code))]
        tray_items: Mutex<KeptItems>,
        /// The menu bar's items the app answers, to relabel in place.
        app_menu: Mutex<AppMenuItems>,
        /// The update the last check found, for install_update.
        update: Mutex<Option<Update>>,
    }

    /// Runs one of the updater's futures to its end. dispatch already runs on
    /// the async runtime, where block_on panics, so it gets a thread of its own.
    fn finish<T: Send>(future: impl Future<Output = T> + Send) -> T {
        std::thread::scope(|scope| {
            scope
                .spawn(|| tauri::async_runtime::block_on(future))
                .join()
                .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
        })
    }

    /// The tray menu's actions as Tauri drew them, and their symbols.
    type KeptItems = HashMap<String, (MenuItem<Wry>, Option<TraySymbol>)>;

    /// An item's text where the menu has no symbols or second lines
    /// (Windows, Linux): a favorite's star first, the second line after.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    fn plain_text(label: &str, detail: Option<&str>, symbol: Option<TraySymbol>) -> String {
        let star = match symbol {
            Some(TraySymbol::Favorite) => "★ ",
            _ => "",
        };
        match detail {
            Some(detail) => menu_text(&format!("{}{} · {}", star, label, detail)),
            None => menu_text(&format!("{}{}", star, label)),
        }
    }

    /// The tray's items as Tauri's (Windows, Linux), keeping the actions'.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    fn menu_item(
        app: &AppHandle,
        item: &TrayItem,
        kept: &mut KeptItems,
    ) -> tauri::Result<Box<dyn IsMenuItem<Wry>>> {
        Ok(match item {
            TrayItem::Header(text) => {
                Box::new(MenuItem::new(app, menu_text(text), false, None::<&str>)?)
            }
            // with_id: MenuItem::new's last argument is an accelerator, not an id
            TrayItem::Action {
                id,
                label,
                detail,
                symbol,
            } => {
                let text = plain_text(label, detail.as_deref(), *symbol);
                let item = MenuItem::with_id(app, id, text, true, None::<&str>)?;
                kept.insert(id.clone(), (item.clone(), *symbol));
                Box::new(item)
            }
            TrayItem::Separator => Box::new(PredefinedMenuItem::separator(app)?),
            TrayItem::Submenu { label, items, .. } => {
                let submenu = Submenu::new(app, menu_text(label), true)?;
                for item in items {
                    submenu.append(menu_item(app, item, kept)?.as_ref())?;
                }
                Box::new(submenu)
            }
            TrayItem::Quit => Box::new(PredefinedMenuItem::quit(app, Some("Quit TaskMint"))?),
        })
    }

    fn predefined(
        app: &AppHandle,
        kind: Predefined,
        label: Option<&str>,
    ) -> tauri::Result<PredefinedMenuItem<Wry>> {
        match kind {
            Predefined::Services => PredefinedMenuItem::services(app, label),
            Predefined::Hide => PredefinedMenuItem::hide(app, label),
            Predefined::HideOthers => PredefinedMenuItem::hide_others(app, label),
            Predefined::ShowAll => PredefinedMenuItem::show_all(app, label),
            Predefined::Quit => PredefinedMenuItem::quit(app, label),
            Predefined::CloseWindow => PredefinedMenuItem::close_window(app, label),
            Predefined::Undo => PredefinedMenuItem::undo(app, label),
            Predefined::Redo => PredefinedMenuItem::redo(app, label),
            Predefined::Cut => PredefinedMenuItem::cut(app, label),
            Predefined::Copy => PredefinedMenuItem::copy(app, label),
            Predefined::Paste => PredefinedMenuItem::paste(app, label),
            Predefined::SelectAll => PredefinedMenuItem::select_all(app, label),
            Predefined::Fullscreen => PredefinedMenuItem::fullscreen(app, label),
            Predefined::Minimize => PredefinedMenuItem::minimize(app, label),
            Predefined::Zoom => PredefinedMenuItem::maximize(app, label),
            Predefined::BringAllToFront => PredefinedMenuItem::bring_all_to_front(app, label),
        }
    }

    /// The menu bar's items the app answers, by id.
    type AppMenuItems = HashMap<&'static str, MenuItem<Wry>>;

    /// The menu bar, and its items the app answers by id.
    fn build_app_menu(app: &AppHandle, menu: &AppMenu) -> tauri::Result<(Menu<Wry>, AppMenuItems)> {
        let bar = Menu::new(app)?;
        let mut actions = HashMap::new();
        for submenu in &menu.submenus {
            // macOS fills these in: the window list, Help's search field
            let built = match submenu.role {
                Some(SubmenuRole::Window) => {
                    Submenu::with_id(app, WINDOW_SUBMENU_ID, submenu.label, true)?
                }
                Some(SubmenuRole::Help) => {
                    Submenu::with_id(app, HELP_SUBMENU_ID, submenu.label, true)?
                }
                None => Submenu::new(app, submenu.label, true)?,
            };
            for item in &submenu.items {
                match item {
                    AppMenuItem::Action(action) => {
                        let item = MenuItem::with_id(
                            app,
                            action.id,
                            &action.label,
                            action.enabled,
                            action.accelerator.as_deref(),
                        )?;
                        built.append(&item)?;
                        actions.insert(action.id, item);
                    }
                    AppMenuItem::Predefined { kind, label } => {
                        built.append(&predefined(app, *kind, *label)?)?
                    }
                    AppMenuItem::Separator => built.append(&PredefinedMenuItem::separator(app)?)?,
                }
            }
            bar.append(&built)?;
        }
        Ok((bar, actions))
    }

    #[cfg_attr(target_os = "macos", allow(dead_code))]
    fn build_menu(
        app: &AppHandle,
        menu: &TrayMenu,
        kept: &mut KeptItems,
    ) -> tauri::Result<Menu<Wry>> {
        let built = Menu::new(app)?;
        for item in &menu.0 {
            built.append(menu_item(app, item, kept)?.as_ref())?;
        }
        Ok(built)
    }

    /// macOS's one-color menu-bar icon (None elsewhere, or if it won't load).
    fn tray_template() -> Option<Image<'static>> {
        if !cfg!(target_os = "macos") {
            return None;
        }
        Image::from_bytes(include_bytes!("../../icons/tray-template.png"))
            .inspect_err(|e| log::error!("Failed to load {}: {:?}", ICON_TRAY_TEMPLATE, e))
            .ok()
    }

    fn tray_icon() -> tauri::Result<Image<'static>> {
        Image::from_bytes(include_bytes!("../../icons/32x32.png")).or_else(|e| {
            log::error!(
                "Failed to load {}: {:?}; trying {}",
                ICON_TRAY_PRIMARY,
                e,
                ICON_TRAY_FALLBACK
            );
            Image::from_bytes(include_bytes!("../../icons/icon.png"))
        })
    }

    impl DesktopParts {
        /// The tray icon's handle, taken out of the lock: Tauri runs tray calls
        /// on the main thread and waits for them, so holding the lock through
        /// one would deadlock against a menu click handled there.
        fn tray(&self) -> Option<TrayIcon> {
            self.tray.lock().unwrap_or_else(|e| e.into_inner()).clone()
        }

        pub fn pick_folder(&self, app: &AppHandle, title: &str) -> Option<PathBuf> {
            app.dialog()
                .file()
                .set_title(title)
                .blocking_pick_folder()
                .map(|path| PathBuf::from(path.to_string()))
        }

        pub fn render_tray(&self, app: &AppHandle, menu: &TrayMenu) -> Result<(), String> {
            if let Some(tray) = self.tray() {
                return self.show_tray_menu(app, &tray, menu);
            }
            let tray = self.create_tray(app)?;
            let shown = self.show_tray_menu(app, &tray, menu);
            if shown.is_err() {
                // No menu, no tray: the window then closes as usual
                app.remove_tray_by_id(tray.id());
                *self.tray.lock().unwrap_or_else(|e| e.into_inner()) = None;
            }
            shown
        }

        /// The tray icon, with no menu yet.
        fn create_tray(&self, app: &AppHandle) -> Result<TrayIcon, String> {
            let handle = app.clone();
            let builder = match tray_template() {
                Some(template) => TrayIconBuilder::new().icon(template).icon_as_template(true),
                None => TrayIconBuilder::new().icon(tray_icon().map_err(text)?),
            };
            let icon = builder
                .tooltip(TRAY_TOOLTIP_APP_NAME)
                .on_tray_icon_event(move |_tray, event| {
                    if let TrayIconEvent::DoubleClick { .. } = event {
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.show().and_then(|()| window.set_focus());
                        }
                    }
                })
                .build(app)
                .map_err(text)?;
            *self.tray.lock().unwrap_or_else(|e| e.into_inner()) = Some(icon.clone());
            Ok(icon)
        }

        /// macOS builds its own (macos_tray.rs), on the main thread.
        #[cfg(target_os = "macos")]
        fn show_tray_menu(
            &self,
            _app: &AppHandle,
            tray: &TrayIcon,
            menu: &TrayMenu,
        ) -> Result<(), String> {
            let menu = menu.clone();
            tray.with_inner_tray_icon(move |inner| {
                let built = crate::platform::macos_tray::build(&menu)?;
                inner.set_menu(Some(Box::new(built)));
                Ok(())
            })
            .map_err(text)?
        }

        #[cfg(not(target_os = "macos"))]
        fn show_tray_menu(
            &self,
            app: &AppHandle,
            tray: &TrayIcon,
            menu: &TrayMenu,
        ) -> Result<(), String> {
            let mut kept = HashMap::new();
            let built = build_menu(app, menu, &mut kept).map_err(text)?;
            tray.set_menu(Some(built)).map_err(text)?;
            *self.tray_items.lock().unwrap_or_else(|e| e.into_inner()) = kept;
            Ok(())
        }

        pub fn update_tray(&self, changes: &[TrayText]) -> Result<(), String> {
            let Some(tray) = self.tray() else {
                return Err("there's no tray icon".to_string());
            };
            #[cfg(target_os = "macos")]
            {
                let changes = changes.to_vec();
                tray.with_inner_tray_icon(move |_| crate::platform::macos_tray::update(&changes))
                    .map_err(text)
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = tray;
                // Out of the lock: Tauri runs menu calls on the main thread
                let kept = self
                    .tray_items
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                for change in changes {
                    if let Some((item, symbol)) = kept.get(&change.id) {
                        item.set_text(plain_text(&change.label, change.detail.as_deref(), *symbol))
                            .map_err(text)?;
                    }
                }
                Ok(())
            }
        }

        pub fn set_tray_status(&self, status: &TrayStatus) -> Result<(), String> {
            let Some(tray) = self.tray() else {
                return Err("there's no tray icon".to_string());
            };
            tray.set_tooltip(Some(&status.tooltip)).map_err(text)?;
            // macOS shows a title beside the icon
            #[cfg(target_os = "macos")]
            {
                let status = status.clone();
                tray.with_inner_tray_icon(move |inner| {
                    if let Some(item) = inner.ns_status_item() {
                        crate::platform::macos_tray::show_status(&item, &status);
                    }
                })
                .map_err(text)?;
            }
            Ok(())
        }

        pub fn has_tray(&self) -> bool {
            self.tray().is_some()
        }

        pub fn render_app_menu(&self, app: &AppHandle, menu: &AppMenu) -> Result<(), String> {
            let (bar, actions) = build_app_menu(app, menu).map_err(text)?;
            app.set_menu(bar).map_err(text)?;
            *self.app_menu.lock().unwrap_or_else(|e| e.into_inner()) = actions;
            Ok(())
        }

        pub fn update_app_menu(&self, actions: &[Action]) -> Result<(), String> {
            for action in actions {
                // Out of the lock: menu calls run on the main thread and wait
                let item = self
                    .app_menu
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(action.id)
                    .cloned()
                    .ok_or_else(|| format!("the menu bar has no {}", action.id))?;
                item.set_text(&action.label).map_err(text)?;
                item.set_enabled(action.enabled).map_err(text)?;
            }
            Ok(())
        }

        pub fn check_update(&self, app: &AppHandle) -> Result<Option<AvailableUpdate>, String> {
            // A dev build has no update feed (tauri.conf.json): it never
            // updates itself into the real app
            let updater = app.updater().map_err(|error| match error {
                tauri_plugin_updater::Error::EmptyEndpoints => {
                    "Dev builds don't update: install a release to try updates.".to_string()
                }
                error => text(error),
            })?;
            let found = finish(updater.check()).map_err(text)?;
            let available = found.as_ref().map(|update| AvailableUpdate {
                version: update.version.clone(),
                current_version: update.current_version.clone(),
                notes: update.body.clone(),
                changelog: update.raw_json["changelog"].as_str().map(str::to_string),
                date: update.raw_json["pub_date"].as_str().map(str::to_string),
            });
            *self.update.lock().unwrap_or_else(|e| e.into_inner()) = found;
            Ok(available)
        }

        pub fn install_update(
            &self,
            progress: &mut (dyn FnMut(DownloadEvent) + Send),
        ) -> Result<(), String> {
            // A development build's executable isn't an installed app, so the
            // updater would replace the wrong thing
            if cfg!(debug_assertions) {
                return Err(
                    "A development build can't install updates. Build the app to try one."
                        .to_string(),
                );
            }
            let update = self
                .update
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let update = update.ok_or("Check for updates first.")?;
            // Both callbacks report to `progress`, one at a time
            let progress = Mutex::new(progress);
            let report = |event| (progress.lock().unwrap_or_else(|e| e.into_inner()))(event);
            finish(update.download_and_install(
                |bytes, total| {
                    report(DownloadEvent::Chunk {
                        bytes: bytes as u64,
                        total,
                    })
                },
                || report(DownloadEvent::Downloaded),
            ))
            .map_err(text)
        }
    }
}

/// A phone's or tablet's stand-in for the desktop parts: none of them is
/// there, except updates, which a phone checks in the release feed. The
/// app downloads the APK itself (AppUpdate.kt); the browser can instead
/// (apk_update).
#[cfg(mobile)]
mod mobile {
    use super::text;
    use crate::app_menu::model::{Action, AppMenu};
    use crate::environment::Environment;
    use crate::platform::{AvailableUpdate, DownloadEvent};
    use crate::tray::model::{TrayMenu, TrayStatus, TrayText};
    use std::path::PathBuf;
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::AppHandle;
    use tauri_plugin_opener::OpenerExt;

    #[derive(Default)]
    pub struct DesktopParts {
        /// The version the last update check found, for download_update.
        update: Mutex<Option<String>>,
    }

    fn missing(what: &str) -> String {
        format!("{} isn't available on a phone or tablet.", what)
    }

    impl DesktopParts {
        pub fn pick_folder(&self, _app: &AppHandle, _title: &str) -> Option<PathBuf> {
            None
        }

        pub fn render_tray(&self, _app: &AppHandle, _menu: &TrayMenu) -> Result<(), String> {
            Err(missing("The system tray"))
        }

        pub fn update_tray(&self, _changes: &[TrayText]) -> Result<(), String> {
            Err(missing("The system tray"))
        }

        pub fn set_tray_status(&self, _status: &TrayStatus) -> Result<(), String> {
            Err(missing("The system tray"))
        }

        pub fn has_tray(&self) -> bool {
            false
        }

        pub fn render_app_menu(&self, _app: &AppHandle, _menu: &AppMenu) -> Result<(), String> {
            Err(missing("The menu bar"))
        }

        pub fn update_app_menu(&self, _actions: &[Action]) -> Result<(), String> {
            Err(missing("The menu bar"))
        }

        pub fn check_update(&self, app: &AppHandle) -> Result<Option<AvailableUpdate>, String> {
            // A dev build has no update feed: it never updates into the real app
            let feed = Environment::current()
                .update_feed()
                .ok_or("Dev builds don't update: install a release to try updates.")?;
            let body = ureq::get(feed)
                .timeout(Duration::from_secs(30))
                .call()
                .map_err(text)?
                .into_string()
                .map_err(text)?;
            let current = app.package_info().version.to_string();
            let found = crate::apk_update::newer(&body, &current)?;
            *self.update.lock().unwrap_or_else(|e| e.into_inner()) =
                found.as_ref().map(|update| update.version.clone());
            Ok(found)
        }

        pub fn install_update(
            &self,
            _progress: &mut (dyn FnMut(DownloadEvent) + Send),
        ) -> Result<(), String> {
            Err("A phone downloads its update instead.".to_string())
        }

        pub fn download_update(&self, app: &AppHandle) -> Result<(), String> {
            let version = self
                .update
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
                .ok_or("Check for updates first.")?;
            let url = crate::apk_update::download_url(&version);
            app.opener().open_url(url, None::<&str>).map_err(text)
        }
    }
}

/// Asks for permission to notify, unless the user already answered, and
/// runs `allowed` if they allow it.
#[cfg(mobile)]
fn ask_to_notify(app: &AppHandle, allowed: Box<dyn FnOnce() + Send>) {
    use tauri_plugin_notification::PermissionState;
    let notification = app.notification();
    match notification.permission_state() {
        Ok(PermissionState::Granted | PermissionState::Denied) => {}
        Ok(_) => match notification.request_permission() {
            Ok(PermissionState::Granted) => allowed(),
            Ok(_) => {}
            Err(e) => log::error!("Failed to ask for permission to notify: {}", e),
        },
        Err(e) => log::error!("Failed to read the permission to notify: {}", e),
    }
}

impl Platform for TauriPlatform {
    fn emit(&self, event: &str, payload: &Value) -> Result<(), String> {
        self.app.emit(event, payload).map_err(text)
    }

    fn notify(&self, notification: &ShownNotification) -> Result<(), String> {
        // The large body is Android's: without it the plugin's empty inbox
        // style hides the text whenever the notification is expanded
        // (desktops ignore it)
        let builder = self.app.notification().builder();
        // Android's id says which page a tap opens (notifications::id_of)
        #[cfg(target_os = "android")]
        let builder = builder.id(notification.id);
        let builder = builder
            .title(&notification.title)
            .body(&notification.body)
            .large_body(&notification.body);
        let mut builder = routed(builder, notification.channel, notification.opens);
        // A desktop's button acts where the user is (a phone's reminders have
        // none: the running timer's notification has its own)
        #[cfg(desktop)]
        if let Some(button) = notification.button {
            add_notification_buttons(&self.app);
            builder = builder.action_type_id(button.id());
        }
        if notification.sound {
            builder = builder.sound(SOUND);
        }
        builder.show().map_err(text)
    }

    fn schedule_notification(&self, scheduled: &ScheduledNotification) -> Result<(), String> {
        schedule_os_notification(&self.app, scheduled)
    }

    fn cancel_notification(&self, id: i32) -> Result<(), String> {
        cancel_os_notification(&self.app, id)
    }

    fn prepare_notifications(&self) {
        #[cfg(target_os = "android")]
        {
            static PREPARED: std::sync::Once = std::sync::Once::new();
            PREPARED.call_once(|| create_channels(&self.app));
        }
    }

    fn ask_to_notify(&self, _allowed: Box<dyn FnOnce() + Send>) {
        // The plugin answers on the main thread, so the question waits on a
        // thread of its own
        #[cfg(mobile)]
        {
            let app = self.app.clone();
            std::thread::spawn(move || ask_to_notify(&app, _allowed));
        }
    }

    fn set_timer_notice(&self, notice: Option<&TimerNotice>) -> Result<(), String> {
        set_os_timer_notice(&self.app, notice)
    }

    fn set_withdrawal_notice(&self, notice: Option<&WithdrawalNotice>) -> Result<(), String> {
        set_os_withdrawal_notice(&self.app, notice)
    }

    fn pick_save_file(&self, dialog: &SaveDialog) -> Option<PickedFile> {
        self.app
            .dialog()
            .file()
            .set_title(dialog.title)
            .add_filter(dialog.filter_name, &[dialog.extension])
            .set_file_name(&dialog.file_name)
            .blocking_save_file()
            .map(picked)
    }

    fn pick_json_file(&self, title: &str) -> Option<PickedFile> {
        self.app
            .dialog()
            .file()
            .set_title(title)
            .add_filter("JSON Files", &["json"])
            .blocking_pick_file()
            .map(picked)
    }

    fn create_picked(&self, file: &PickedFile) -> std::io::Result<File> {
        open_picked_file(&self.app, file, true)
    }

    fn open_picked(&self, file: &PickedFile) -> std::io::Result<File> {
        open_picked_file(&self.app, file, false)
    }

    fn pick_folder(&self, title: &str) -> Option<PathBuf> {
        self.desktop.pick_folder(&self.app, title)
    }

    fn reveal(&self, path: &Path) -> Result<(), String> {
        self.app.opener().reveal_item_in_dir(path).map_err(text)
    }

    fn open_dir(&self, path: &Path) -> Result<(), String> {
        self.app
            .opener()
            .open_path(path.to_string_lossy(), None::<String>)
            .map_err(text)
    }

    fn open_url(&self, url: &str) -> Result<(), String> {
        self.app
            .opener()
            .open_url(url, None::<String>)
            .map_err(text)
    }

    fn show_main_window(&self) {
        let Some(window) = self.app.get_webview_window("main") else {
            log::error!("Main window not found");
            return;
        };
        // Focusing does nothing to a minimized window (tao), so restore it
        // first. A phone has no minimizing (nor Tauri's unminimize).
        #[cfg(desktop)]
        if let Err(e) = window.unminimize() {
            log::error!("Failed to restore the window: {}", e);
        }
        if let Err(e) = window.show().and_then(|()| window.set_focus()) {
            log::error!("Failed to bring the window forward: {}", e);
        }
    }

    fn render_tray(&self, menu: &TrayMenu) -> Result<(), String> {
        self.desktop.render_tray(&self.app, menu)
    }

    fn update_tray(&self, changes: &[TrayText]) -> Result<(), String> {
        self.desktop.update_tray(changes)
    }

    fn set_tray_status(&self, status: &TrayStatus) -> Result<(), String> {
        self.desktop.set_tray_status(status)
    }

    fn has_tray(&self) -> bool {
        self.desktop.has_tray()
    }

    fn render_app_menu(&self, menu: &AppMenu) -> Result<(), String> {
        self.desktop.render_app_menu(&self.app, menu)
    }

    fn update_app_menu(&self, actions: &[Action]) -> Result<(), String> {
        self.desktop.update_app_menu(actions)
    }

    fn app_version(&self) -> String {
        self.app.package_info().version.to_string()
    }

    fn log_dir(&self) -> Result<PathBuf, String> {
        self.app.path().app_log_dir().map_err(text)
    }

    fn restart(&self) {
        #[cfg(desktop)]
        save_window_state(&self.app);
        self.app.restart()
    }

    fn check_update(&self) -> Result<Option<AvailableUpdate>, String> {
        self.desktop.check_update(&self.app)
    }

    fn install_update(
        &self,
        progress: &mut (dyn FnMut(DownloadEvent) + Send),
    ) -> Result<(), String> {
        self.desktop.install_update(progress)
    }

    #[cfg(mobile)]
    fn download_update(&self) -> Result<(), String> {
        self.desktop.download_update(&self.app)
    }

    /// A desktop installs its updates (install_update).
    #[cfg(desktop)]
    fn download_update(&self) -> Result<(), String> {
        Err("A desktop installs its updates.".to_string())
    }
}
