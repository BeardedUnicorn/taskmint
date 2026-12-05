//! The tray on macOS, drawn the way macOS's own menus are: SF Symbols,
//! section headers, a second line under an item, and the figures beside the
//! icon in digits that keep their width. Tauri's menu API has none of these,
//! so the menu is built with muda (the library under Tauri's own menus: its
//! clicks still reach the app's menu handler, app.rs) and then finished with
//! AppKit.
//!
//! Everything here runs on the main thread (os.rs calls it inside Tauri's
//! `with_inner_tray_icon`). It needs a real menu bar, so the coverage run
//! leaves it out: docs/qa/excluded-code-checklist.md lists its checks.

use crate::tray::model::{TrayItem, TrayMenu, TrayStatus, TraySymbol, TrayText};
use crate::utils::menu_text;
use muda::{ContextMenu, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{AnyThread, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSFont, NSFontAttributeName, NSFontWeightRegular, NSImage, NSMenu, NSMenuItem, NSStatusItem,
};
use objc2_foundation::{
    NSAttributedString, NSDictionary, NSOperatingSystemVersion, NSProcessInfo, NSString,
};
use std::cell::RefCell;
use std::collections::HashMap;

/// The menu's least width: wide enough for its rows as they count up, so
/// it doesn't change size while it's open.
const MENU_MIN_WIDTH: f64 = 250.0;

/// The class of tray-icon's own view that catches the item's clicks.
const TRAY_TARGET: &std::ffi::CStr = c"TaoTrayTarget";

thread_local! {
    /// The shown menu's items whose text can change in place, by id.
    static ITEMS: RefCell<HashMap<String, Retained<NSMenuItem>>> = RefCell::new(HashMap::new());
}

/// Whether this macOS is at least `major.minor`.
fn at_least(major: isize, minor: isize) -> bool {
    NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(NSOperatingSystemVersion {
        majorVersion: major,
        minorVersion: minor,
        patchVersion: 0,
    })
}

/// The SF Symbol each of the menu's symbols is.
fn symbol_name(symbol: TraySymbol) -> &'static str {
    match symbol {
        TraySymbol::Pause => "pause.fill",
        TraySymbol::Play => "play.fill",
        TraySymbol::Stop => "stop.fill",
        TraySymbol::Switch => "arrow.left.arrow.right",
        TraySymbol::Favorite => "star.fill",
        TraySymbol::Add => "plus",
        TraySymbol::AllTasks => "list.bullet",
        TraySymbol::KeepAwayTime => "clock.arrow.circlepath",
        TraySymbol::Today => "clock",
        TraySymbol::Week => "calendar",
        TraySymbol::Withdrawal => "banknote",
        TraySymbol::Window => "macwindow",
        TraySymbol::Settings => "gearshape",
    }
}

/// Builds the tray's menu (what the tray icon's `set_menu` takes), keeping
/// the items `update` changes.
pub fn build(menu: &TrayMenu) -> Result<Menu, String> {
    let mtm = MainThreadMarker::new().ok_or("The tray menu is built on the main thread")?;
    let built = Menu::new();
    for item in muda_items(&menu.0).map_err(|e| e.to_string())? {
        built.append(item.as_ref()).map_err(|e| e.to_string())?;
    }
    // SAFETY: muda's own NSMenu, which lives as long as `built`
    let ns_menu = unsafe { &*(built.ns_menu() as *const NSMenu) };
    ns_menu.setMinimumWidth(MENU_MIN_WIDTH);
    let features = Features::of_this_mac();
    let mut items = HashMap::new();
    finish(ns_menu, &menu.0, features, mtm, &mut items);
    ITEMS.with(|kept| *kept.borrow_mut() = items);
    Ok(built)
}

/// Puts new text into the menu shown: an open one shows it at once.
pub fn update(changes: &[TrayText]) {
    let features = Features::of_this_mac();
    ITEMS.with(|kept| {
        let kept = kept.borrow();
        for change in changes {
            if let Some(item) = kept.get(&change.id) {
                set_text(item, &change.label, change.detail.as_deref(), features);
            }
        }
    });
}

/// The title beside the icon, in the menu bar's font with digits that keep
/// their width (the item doesn't jostle its neighbours as the figures
/// count), and the icon and title dimmed while the timer is paused.
pub fn show_status(status_item: &NSStatusItem, status: &TrayStatus) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Some(button) = status_item.button(mtm) else {
        return;
    };
    let size = NSFont::menuBarFontOfSize(0.0).pointSize();
    // SAFETY: AppKit's own constants
    let (weight, font_key) = unsafe { (NSFontWeightRegular, NSFontAttributeName) };
    let font = NSFont::monospacedDigitSystemFontOfSize_weight(size, weight);
    let attributes = NSDictionary::<_, AnyObject>::from_slices(&[font_key], &[&*font]);
    let text = NSString::from_str(status.title.as_deref().unwrap_or(""));
    // SAFETY: an NSFont for the font key, as AppKit takes it
    let title = unsafe {
        NSAttributedString::initWithString_attributes(
            NSAttributedString::alloc(),
            &text,
            Some(&attributes),
        )
    };
    button.setAttributedTitle(&title);
    button.setAppearsDisabled(status.dimmed);
    // The tray icon library catches clicks with a view of its own over the
    // button, sized when it last set the icon, title or tooltip itself: it
    // grows with the title here, or a click on the figures would miss it
    for view in button.subviews().iter() {
        if view.class().name() == TRAY_TARGET {
            view.setFrame(button.frame());
        }
    }
}

/// What this macOS draws in a menu.
#[derive(Clone, Copy)]
struct Features {
    symbols: bool,
    section_headers: bool,
    subtitles: bool,
}

impl Features {
    fn of_this_mac() -> Self {
        Self {
            symbols: at_least(11, 0),
            section_headers: at_least(14, 0),
            subtitles: at_least(14, 4),
        }
    }
}

/// The menu's items as muda's, but the headers (AppKit's own, `finish`).
fn muda_items(items: &[TrayItem]) -> muda::Result<Vec<Box<dyn IsMenuItem>>> {
    let mut built: Vec<Box<dyn IsMenuItem>> = Vec::new();
    for item in items {
        match item {
            TrayItem::Header(_) => {}
            TrayItem::Action { id, label, .. } => built.push(Box::new(MenuItem::with_id(
                id.as_str(),
                menu_text(label),
                true,
                None,
            ))),
            TrayItem::Separator => built.push(Box::new(PredefinedMenuItem::separator())),
            TrayItem::Submenu { label, items, .. } => {
                let submenu = Submenu::new(menu_text(label), true);
                for child in muda_items(items)? {
                    submenu.append(child.as_ref())?;
                }
                built.push(Box::new(submenu));
            }
            TrayItem::Quit => built.push(Box::new(PredefinedMenuItem::quit(Some("Quit TaskMint")))),
        }
    }
    Ok(built)
}

/// Adds what muda can't to `ns_menu`, which holds `items` but their
/// headers, in order: the headers, the symbols and the second lines.
fn finish(
    ns_menu: &NSMenu,
    items: &[TrayItem],
    features: Features,
    mtm: MainThreadMarker,
    kept: &mut HashMap<String, Retained<NSMenuItem>>,
) {
    for (index, item) in items.iter().enumerate() {
        // The headers before this one are in by now
        let index = index as isize;
        match item {
            TrayItem::Header(text) => {
                ns_menu.insertItem_atIndex(&header(text, features, mtm), index);
            }
            TrayItem::Action {
                id,
                label,
                detail,
                symbol,
            } => {
                let Some(ns_item) = ns_menu.itemAtIndex(index) else {
                    continue;
                };
                set_symbol(&ns_item, *symbol, features);
                set_text(&ns_item, label, detail.as_deref(), features);
                kept.insert(id.clone(), ns_item);
            }
            TrayItem::Submenu { symbol, items, .. } => {
                let Some(ns_item) = ns_menu.itemAtIndex(index) else {
                    continue;
                };
                set_symbol(&ns_item, *symbol, features);
                if let Some(submenu) = ns_item.submenu() {
                    finish(&submenu, items, features, mtm, kept);
                }
            }
            TrayItem::Separator | TrayItem::Quit => {}
        }
    }
}

/// A section's heading: macOS's own (14 and later), else a line that can't
/// be clicked.
fn header(text: &str, features: Features, mtm: MainThreadMarker) -> Retained<NSMenuItem> {
    let title = NSString::from_str(text);
    if features.section_headers {
        return NSMenuItem::sectionHeaderWithTitle(&title, mtm);
    }
    // SAFETY: a plain item with no action
    let item = unsafe {
        NSMenuItem::initWithTitle_action_keyEquivalent(
            NSMenuItem::alloc(mtm),
            &title,
            None,
            &NSString::new(),
        )
    };
    item.setEnabled(false);
    item
}

fn set_symbol(item: &NSMenuItem, symbol: Option<TraySymbol>, features: Features) {
    let Some(symbol) = symbol.filter(|_| features.symbols) else {
        return;
    };
    let name = NSString::from_str(symbol_name(symbol));
    if let Some(image) = NSImage::imageWithSystemSymbolName_accessibilityDescription(&name, None) {
        item.setImage(Some(&image));
    }
}

/// The item's text as the user reads it (set here, AppKit takes no
/// mnemonics): the second line under it, or after it before macOS 14.4.
fn set_text(item: &NSMenuItem, label: &str, detail: Option<&str>, features: Features) {
    match detail {
        Some(detail) if features.subtitles => {
            item.setTitle(&NSString::from_str(label));
            item.setSubtitle(Some(&NSString::from_str(detail)));
        }
        Some(detail) => item.setTitle(&NSString::from_str(&format!("{} · {}", label, detail))),
        None => item.setTitle(&NSString::from_str(label)),
    }
}
