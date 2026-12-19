use crate::managers::meeting::MeetingManager;
use crate::meeting::types::{
    MeetingControl, MeetingListItem, MeetingRecord, MeetingStartOptions, SystemAudioDevice,
};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

#[tauri::command(async)]
#[specta::specta]
pub fn start_meeting(
    app: AppHandle,
    options: MeetingStartOptions,
) -> Result<MeetingRecord, String> {
    meeting_manager(&app)?.start_meeting(options)
}

#[tauri::command(async)]
#[specta::specta]
pub fn stop_meeting(app: AppHandle) -> Result<MeetingRecord, String> {
    meeting_manager(&app)?.stop_meeting()
}

#[tauri::command]
#[specta::specta]
pub fn list_meetings(app: AppHandle) -> Result<Vec<MeetingListItem>, String> {
    meeting_manager(&app)?.list_meetings()
}

#[tauri::command]
#[specta::specta]
pub fn get_meeting(app: AppHandle, id: i64) -> Result<MeetingRecord, String> {
    meeting_manager(&app)?.get_meeting(id)
}

#[tauri::command]
#[specta::specta]
pub fn rename_meeting_speaker(
    app: AppHandle,
    meeting_id: i64,
    speaker_id: String,
    display_name: String,
) -> Result<MeetingRecord, String> {
    meeting_manager(&app)?.rename_speaker(meeting_id, speaker_id, display_name)
}

#[tauri::command]
#[specta::specta]
pub fn delete_meeting(app: AppHandle, id: i64) -> Result<(), String> {
    meeting_manager(&app)?.delete_meeting(id)?;
    crate::provider::configure(id, false, false);
    crate::flow::delete(&app, id)
}

#[tauri::command]
#[specta::specta]
pub fn export_meeting_markdown(app: AppHandle, id: i64) -> Result<String, String> {
    meeting_manager(&app)?.export_markdown(id)
}

// `async` matters here: without it Tauri runs this on the main thread, and `blocking_save_file`
// then waits for a dialog that only the main thread can show — the app beach-balls forever with
// the Save panel stuck. Marking the command async moves it to a worker thread, so the main thread
// stays free to run the panel.
#[tauri::command(async)]
#[specta::specta]
pub fn save_meeting_markdown(app: AppHandle, id: i64) -> Result<Option<String>, String> {
    let markdown = meeting_manager(&app)?.export_markdown(id)?;
    let meeting = meeting_manager(&app)?.get_meeting(id)?;
    let suggested = format!("{}.md", sanitize_filename(&meeting.title));
    let path = app
        .dialog()
        .file()
        .set_file_name(&suggested)
        .add_filter("Markdown", &["md"])
        .blocking_save_file();
    let Some(file) = path else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, markdown).map_err(|e| format!("Failed to write file: {e}"))?;
    Ok(Some(path.to_string_lossy().to_string()))
}

#[tauri::command]
#[specta::specta]
pub fn meeting_get_assistant(app: AppHandle, meeting_id: i64) -> Result<bool, String> {
    meeting_manager(&app)?.assistant(meeting_id, None)
}

#[tauri::command]
#[specta::specta]
pub fn meeting_set_assistant(
    app: AppHandle,
    meeting_id: i64,
    use_codex: bool,
    automatic_codex: Option<bool>,
) -> Result<bool, String> {
    meeting_manager(&app)?.assistant(meeting_id, Some((use_codex,automatic_codex.unwrap_or(false))))
}

#[tauri::command]
#[specta::specta]
pub fn meeting_get_summary_focus(app: AppHandle, meeting_id: i64) -> Result<String, String> {
    meeting_manager(&app)?.summary_focus(meeting_id, None)
}

#[tauri::command]
#[specta::specta]
pub fn meeting_set_summary_focus(app: AppHandle, meeting_id: i64, focus: String) -> Result<(), String> {
    meeting_manager(&app)?.summary_focus(meeting_id, Some(&focus)).map(|_| ())
}

#[tauri::command]
#[specta::specta]
pub fn meeting_get_audio_device(app: AppHandle) -> Result<String, String> {
    meeting_manager(&app)?.system_audio_device()
}

#[tauri::command(async)]
#[specta::specta]
pub fn meeting_set_audio_device(app: AppHandle, device: String) -> Result<(), String> {
    let manager = meeting_manager(&app)?;
    if device != "auto" && !manager.list_system_audio_devices()?.iter().any(|d| d.name == device) {
        return Err("Источник звука недоступен. Выберите другой источник.".into());
    }
    manager.save_preference("system_audio_device", &device)
}

#[tauri::command]
#[specta::specta]
pub fn meeting_get_shortcuts(app: AppHandle) -> Result<Option<bool>, String> {
    Ok(meeting_manager(&app)?.preference("shortcuts")?.map(|value| value == "on"))
}

#[tauri::command]
#[specta::specta]
pub fn meeting_set_shortcuts(app: AppHandle, enabled: bool) -> Result<(), String> {
    meeting_manager(&app)?.save_preference("shortcuts", if enabled { "on" } else { "off" })?;
    app.emit("meeting-shortcuts-changed", enabled).map_err(|e| e.to_string())
}

#[tauri::command(async)]
#[specta::specta]
pub fn list_system_audio_devices(app: AppHandle) -> Result<Vec<SystemAudioDevice>, String> {
    meeting_manager(&app)?.list_system_audio_devices()
}

#[tauri::command]
#[specta::specta]
pub fn get_meeting_your_name(app: AppHandle) -> Result<String, String> {
    Ok(meeting_manager(&app)?.default_your_name())
}

#[tauri::command]
#[specta::specta]
pub fn set_meeting_your_name(app: AppHandle, name: String) -> Result<(), String> {
    meeting_manager(&app)?.set_default_your_name(&name)
}

#[tauri::command]
#[specta::specta]
pub fn is_meeting_recording(app: AppHandle) -> Result<bool, String> {
    Ok(meeting_manager(&app)?.is_recording())
}

#[tauri::command]
#[specta::specta]
pub fn get_active_meeting(app: AppHandle) -> Result<Option<MeetingRecord>, String> {
    let manager = meeting_manager(&app)?;
    match manager.active_meeting_id() {
        Some(id) => manager.get_meeting(id).map(Some),
        None => Ok(None),
    }
}

#[tauri::command]
#[specta::specta]
pub fn meeting_get_control(app: AppHandle) -> Result<MeetingControl, String> {
    Ok(meeting_manager(&app)?.control())
}

#[tauri::command]
#[specta::specta]
pub fn meeting_set_control(app: AppHandle, paused: bool, muted: bool) -> Result<MeetingControl, String> {
    meeting_manager(&app)?.set_control(paused, muted)
}

#[tauri::command]
#[specta::specta]
pub fn get_meeting_speaker_id_enabled(app: AppHandle) -> Result<bool, String> {
    Ok(crate::settings::get_settings(&app).meeting_speaker_id_enabled)
}

#[tauri::command]
#[specta::specta]
pub fn set_meeting_speaker_id_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    let mut settings = crate::settings::get_settings(&app);
    settings.meeting_speaker_id_enabled = enabled;
    crate::settings::write_settings(&app, settings);

    Ok(())
}

/// Whether the speaker-ID model has finished downloading (so the frontend
/// can show "downloading..." vs "ready" without polling the filesystem).
#[tauri::command]
#[specta::specta]
pub fn is_meeting_speaker_id_model_ready(app: AppHandle) -> Result<bool, String> {
    let _ = app;
    Ok(false)
}

/// The key is read in Rust only. Consent is scoped to this live session.
#[tauri::command]
#[specta::specta]
pub fn meeting_audio_permission(
    app: AppHandle,
    window: tauri::WebviewWindow,
    meeting_id: i64,
    enabled: Option<bool>,
) -> Result<Option<bool>, String> {
    if window.label() != "meeting_panel" {return Err("Откройте окно встречи".into());}
    let Some(state)=meeting_manager(&app)?.recheck(meeting_id) else {return Ok(None)};
    if crate::meeting::refine_audio::audio_key().is_none() || !crate::provider::cloud_enabled(meeting_id,false){return Ok(None)}
    if let Some(value)=enabled {state.set_upload(value);}
    Ok(Some(state.upload_enabled()))
}

/// The webview can select an existing utterance, never a file, model or arbitrary PCM.
#[tauri::command]
#[specta::specta]
pub async fn meeting_recheck_audio(
    app: AppHandle,
    window: tauri::WebviewWindow,
    meeting_id: i64,
    utterance_id: i64,
    manual: Option<bool>,
    context: Option<String>,
) -> Result<String, String> {
    if window.label() != "meeting_panel" {
        return Err("Откройте окно встречи".into());
    }
    let Some(recheck) = meeting_manager(&app)?.recheck(meeting_id) else {
        return Ok(String::new());
    };
    if manual==Some(true) {
        if let Some(text)=recheck.remote_reading(meeting_id,utterance_id,true,context.as_deref().unwrap_or("")).await {
            return Ok(text);
        }
    }
    let path = crate::portable::app_data_dir(&app)
        .map_err(|e| e.to_string())?
        .join("models")
        .join("ggml-small.bin");
    Ok(recheck.recognize(meeting_id, utterance_id, path).await)
}

fn meeting_manager(app: &AppHandle) -> Result<Arc<MeetingManager>, String> {
    app.try_state::<Arc<MeetingManager>>()
        .map(|s| s.inner().clone())
        .ok_or_else(|| "Meeting manager is not initialized".to_string())
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "meeting".to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}
