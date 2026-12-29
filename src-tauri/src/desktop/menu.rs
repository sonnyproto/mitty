//! Keep the native Edit menu and window controls. Only the menu's Close
//! command follows the current project tab.
use tauri::{
    menu::{Menu, MenuEvent, MenuItem, MenuItemKind},
    AppHandle, Emitter, Wry,
};

const CLOSE_TAB: &str = "mitty:close-tab";

pub(crate) fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    let close = MenuItem::with_id(app, CLOSE_TAB, "Close Tab", true, Some("Cmd+W"))?;
    // Tauri includes Close Window in both File and Window. Muda may return
    // the mnemonic marker when a menu hasn't been attached to a window yet.
    for item in menu.items()? {
        let Some(submenu) = item.as_submenu() else {
            continue;
        };
        for (index, entry) in submenu.items()?.into_iter().enumerate() {
            if let MenuItemKind::Predefined(command) = entry {
                if command.text()?.replace('&', "") == "Close Window" {
                    submenu.remove_at(index)?;
                    submenu.insert(&close, index)?;
                }
            }
        }
    }
    Ok(menu)
}

pub(crate) fn handle(app: &AppHandle, event: MenuEvent) {
    if event.id() == CLOSE_TAB {
        let _ = app.emit_to("main", CLOSE_TAB, ());
    }
}
