// The private fork cannot replace the original app or install upstream updates.
#[test]
fn independent_meeting_profile() {
    let cfg: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(cfg["identifier"], "com.local.handymeet");
    assert_eq!(cfg["productName"], "HandyMeet");
    assert!(cfg["plugins"]["updater"].is_null());
    assert_eq!(cfg["bundle"]["createUpdaterArtifacts"], false);
}

#[test]
fn quit_reaches_the_single_instance_plugin_before_cold_exit() {
    let code = include_str!("../src/lib.rs");
    let plugin = code.find("tauri_plugin_single_instance::init").unwrap();
    let quit = code.find("if cli_args.quit {").unwrap();
    let gui = code.find("initialize_core_logic(&app_handle);").unwrap();
    assert!(plugin < quit && quit < gui);
}
