use crate::meeting::{control::Controls, types::MeetingControl};
use crate::meeting::capture::{self, CaptureHandle};
use crate::meeting::diarize::{self, SpeakerTracker};
use crate::meeting::notes;
use crate::meeting::store::MeetingStore;
use crate::meeting::types::{
    AudioSource, MeetingListItem, MeetingRecord, MeetingStartOptions, MeetingStatus,
    MeetingUtterance, MeetingUtteranceEvent, SystemAudioDevice,
};
use crate::managers::audio::AudioRecordingManager;
use crate::managers::transcription::TranscriptionManager;
use crate::settings::get_settings;
use anyhow::Result;
use chrono::Local;
use log::{info, warn};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

const FRAME_SAMPLES: usize = 480; // 30 ms at 16 kHz
const MIN_SPEECH_FRAMES: usize = 20; // 600 ms
const MAX_SPEECH_FRAMES: usize = 200; // 6 s max for timely hints during monologues
const HANGOVER_FRAMES: usize = 10;
const ENERGY_THRESHOLD: f32 = 0.012;

struct SourceVad {
    speaking: bool,
    hangover: usize,
    buffer: Vec<f32>,
    start_ms: i64,
}

impl SourceVad {
    fn new() -> Self {
        Self {
            speaking: false,
            hangover: 0,
            buffer: Vec::new(),
            start_ms: 0,
        }
    }
}

struct TranscribeJob {
    source: AudioSource,
    speaker_id: String,
    speaker_name: String,
    start_ms: i64,
    end_ms: i64,
    audio: Vec<f32>,
}

struct LiveSession {
    controls: Arc<Controls>,
    meeting_id: i64,
    stop: Arc<AtomicBool>,
    capture: Option<CaptureHandle>,
    worker: Option<thread::JoinHandle<()>>,
}

pub struct MeetingManager {
    app_handle: AppHandle,
    store: Mutex<MeetingStore>,
    session: Mutex<Option<LiveSession>>,
}

impl MeetingManager {
    pub fn new(app_handle: &AppHandle) -> Result<Self> {
        let app_data_dir = crate::portable::app_data_dir(app_handle)?;
        Ok(Self {
            app_handle: app_handle.clone(),
            store: Mutex::new(MeetingStore::new(app_data_dir)?),
            session: Mutex::new(None),
        })
    }

    pub fn control(&self) -> MeetingControl {
        let guard = self.session.lock().unwrap();
        let Some(session) = guard.as_ref() else { return MeetingControl::default() };
        let (paused, muted) = session.controls.snapshot();
        MeetingControl { paused, muted }
    }

    pub fn set_control(&self, paused: bool, muted: bool) -> Result<MeetingControl, String> {
        let guard = self.session.lock().unwrap();
        let session = guard.as_ref().ok_or("No active meeting")?;
        session.controls.set(paused, muted);
        Ok(MeetingControl { paused, muted })
    }

    pub fn assistant(&self, meeting_id: i64, choice: Option<bool>) -> Result<bool, String> {
        // Hold the live session lock across the check and update so a stale
        // request cannot alter the provider used for a completed meeting.
        let session = self.session.lock().unwrap();
        let active = session.as_ref().map(|live| live.meeting_id);
        crate::meeting::control::require_active(active, meeting_id)?;
        if let Some(use_codex) = choice {
            crate::provider::select(meeting_id, use_codex);
        }
        Ok(crate::provider::cloud_enabled(meeting_id, false))
    }

    pub fn is_recording(&self) -> bool {
        self.session.lock().unwrap().is_some()
    }

    pub fn meeting_is_recording(app: &AppHandle) -> bool {
        app.try_state::<Arc<MeetingManager>>()
            .is_some_and(|manager| manager.is_recording())
    }

    pub(crate) fn preference(&self, key: &str) -> Result<Option<String>, String> {
        self.store.lock().unwrap().get_kv(key).map_err(|e| e.to_string())
    }

    pub(crate) fn save_preference(&self, key: &str, value: &str) -> Result<(), String> {
        self.store.lock().unwrap().set_kv(key, value).map_err(|e| e.to_string())
    }

    pub fn system_audio_device(&self) -> Result<String, String> {
        Ok(self.preference("system_audio_device")?
            .filter(|device| !device.is_empty())
            .unwrap_or_else(|| "auto".into()))
    }

    pub fn default_your_name(&self) -> String {
        self.preference("your_name").ok().flatten()
            .filter(|s| !s.trim().is_empty() && s != "You")
            .unwrap_or_else(|| {
                let ru = get_settings(&self.app_handle).app_language.starts_with("ru");
                if ru { "Я".into() } else { "You".into() }
            })
    }

    pub fn set_default_your_name(&self, name: &str) -> Result<(), String> {
        self.save_preference("your_name", name.trim())
    }

    pub fn start_meeting(&self, options: MeetingStartOptions) -> Result<MeetingRecord, String> {
        let mut session_guard = self.session.lock().unwrap();
        let audio = self.app_handle.try_state::<Arc<AudioRecordingManager>>()
            .ok_or("Audio manager unavailable")?;
        if crate::meeting::control::DictationGate::reserved(audio.dictation.snapshot())
            || audio.is_recording()
            || self
                .app_handle
                .try_state::<Arc<TranscriptionManager>>()
                .is_some_and(|tm| tm.is_streaming())
        {
            return Err("Stop dictation before starting a meeting".to_string());
        }

        if session_guard.is_some() {
            return Err("A meeting is already being recorded".to_string());
        }

        let your_name = match options.your_name.filter(|s| !s.trim().is_empty()) {
            Some(name) => {
                self.set_default_your_name(&name)?;
                name
            }
            None => self.default_your_name(),
        };
        let system_audio_device = match options.system_audio_device {
            Some(device) => device,
            None => self.system_audio_device()?,
        };

        let title = options.title.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| {
            format!("Meeting {}", Local::now().format("%b %-d, %-I:%M %p"))
        });
        let started_at = now_ms();

        let settings = get_settings(&self.app_handle);
        if settings.selected_model.is_empty() {
            return Err("Выберите модель распознавания в разделе моделей.".into());
        }
        let tm = self.app_handle.try_state::<Arc<TranscriptionManager>>().ok_or("Speech engine unavailable")?;
        tm.initiate_model_load(true);
        let controls = Arc::new(Controls::default());
        let worker_controls = controls.clone();
        let (frame_tx, frame_rx) = mpsc::channel();
        // Microphones first, the row second. Capture is the step that actually fails — no
        // microphone permission, a device that has gone away, no loopback for system audio — and
        // when the row was written first, every one of those failures left a meeting stranded in
        // "recording" with nothing in it, for ever. Nothing is written down until there is
        // something to record.
        let capture = capture::start_dual_capture(
            settings.selected_microphone.clone(),
            settings.selected_channel,
            Some(system_audio_device),
            Arc::clone(&audio.dictation),
            frame_tx,
        )
        .map_err(|e| e.to_string())?;

        let meeting_id = match self
            .store
            .lock()
            .unwrap()
            .create_meeting(&title, &your_name, started_at)
        {
            Ok(id) => id,
            Err(err) => {
                // Do not leave the microphone live for a meeting that does not exist.
                capture.stop();
                return Err(err.to_string());
            }
        };

        let stop = Arc::new(AtomicBool::new(false));
        let app = self.app_handle.clone();
        let your_name_clone = your_name.clone();
        let worker_stop = Arc::clone(&stop);
        let speaker_id_enabled = settings.meeting_speaker_id_enabled;
        let worker = thread::Builder::new()
            .name("meeting-session".into())
            .spawn(move || {
                run_session(
                    app,
                    meeting_id,
                    your_name_clone,
                    started_at,
                    frame_rx,
                    worker_stop,
                    worker_controls,
                    speaker_id_enabled,
                );
            })
            .map_err(|e| e.to_string())?;

        crate::provider::select(meeting_id, options.use_codex);
        *session_guard = Some(LiveSession {
            controls,
            meeting_id,
            stop,
            capture: Some(capture),
            worker: Some(worker),
        });
        drop(session_guard);

        info!("Started meeting {meeting_id}");
        self.get_meeting(meeting_id)
    }

    pub fn stop_meeting(&self) -> Result<MeetingRecord, String> {
        let mut session_guard = self.session.lock().unwrap();
        let mut session = session_guard
            .take()
            .ok_or_else(|| "No meeting is being recorded".to_string())?;
        let meeting_id = session.meeting_id;
        session.stop.store(true, Ordering::Relaxed);
        if let Some(capture) = session.capture.take() {
            capture.stop();
        }
        drop(session_guard);
        if let Some(worker) = session.worker.take() {
            let _ = worker.join();
        }
        info!("Stopped meeting {meeting_id}");
        self.get_meeting(meeting_id)
    }

    pub fn list_meetings(&self) -> Result<Vec<MeetingListItem>, String> {
        self.store
            .lock()
            .unwrap()
            .list_meetings()
            .map_err(|e| e.to_string())
    }

    pub fn get_meeting(&self, id: i64) -> Result<MeetingRecord, String> {
        self.store
            .lock()
            .unwrap()
            .get_meeting(id)
            .map_err(|e| e.to_string())
    }

    pub fn rename_speaker(
        &self,
        meeting_id: i64,
        speaker_id: String,
        display_name: String,
    ) -> Result<MeetingRecord, String> {
        if display_name.trim().is_empty() {
            return Err("Speaker name cannot be empty".to_string());
        }
        {
            let store = self.store.lock().unwrap();
            store
                .rename_speaker(meeting_id, &speaker_id, display_name.trim())
                .map_err(|e| e.to_string())?;
            if speaker_id == "you" {
                let _ = store.set_kv("your_name", display_name.trim());
            }
        }
        self.get_meeting(meeting_id)
    }

    pub fn delete_meeting(&self, id: i64) -> Result<(), String> {
        if let Some(session) = self.session.lock().unwrap().as_ref() {
            if session.meeting_id == id {
                return Err("Stop the meeting before deleting it".to_string());
            }
        }
        self.store
            .lock()
            .unwrap()
            .delete_meeting(id)
            .map_err(|e| e.to_string())
    }

    pub fn export_markdown(&self, id: i64) -> Result<String, String> {
        let meeting = self.get_meeting(id)?;
        Ok(crate::meeting::stash::markdown_for(&meeting))
    }

    pub fn list_system_audio_devices(&self) -> Result<Vec<SystemAudioDevice>, String> {
        let mut devices = vec![SystemAudioDevice {
            name: "auto".to_string(),
            is_default: true,
        }];
        match capture::list_system_audio_candidates() {
            Ok(found) => {
                for device in found {
                    devices.push(SystemAudioDevice {
                        name: device.name,
                        is_default: false,
                    });
                }
            }
            Err(err) => warn!("Could not list loopback candidates: {err}"),
        }
        Ok(devices)
    }

    pub fn active_meeting_id(&self) -> Option<i64> {
        self.session.lock().unwrap().as_ref().map(|s| s.meeting_id)
    }
}

fn run_session(
    app: AppHandle,
    meeting_id: i64,
    your_name: String,
    started_at: i64,
    frame_rx: mpsc::Receiver<(AudioSource, Vec<f32>)>,
    stop: Arc<AtomicBool>,
    controls: Arc<Controls>,
    speaker_id_enabled: bool,
) {
    let Some(manager) = app.try_state::<Arc<MeetingManager>>() else {
        warn!("Meeting manager missing in session thread");
        return;
    };

    let _ = manager
        .store
        .lock()
        .unwrap()
        .set_status(meeting_id, MeetingStatus::Recording);

    let (job_tx, job_rx) = mpsc::channel::<TranscribeJob>();
    let transcribe_stop = Arc::clone(&stop);
    let transcribe_app = app.clone();
    let transcribe_your_name = your_name.clone();
    let transcribe_thread = thread::Builder::new()
        .name("meeting-transcribe".into())
        .spawn(move || {
            transcribe_loop(
                transcribe_app,
                meeting_id,
                transcribe_your_name,
                job_rx,
                transcribe_stop,
            )
        })
        .ok();

    let mut mic_vad = SourceVad::new();
    let mut sys_vad = SourceVad::new();
    // System audio has always been clustered into distinct speakers; that
    // stays on unconditionally (now optionally ML-backed). The mic only gets
    // its own tracker (mic could have multiple in-person voices) when the
    // setting is on — off by default reproduces the old "mic is always you"
    // behavior exactly.
    let (mut mic_tracker, mut sys_tracker) = SpeakerTracker::pair();
    let origin = Instant::now();

    let mut last_mic = Instant::now();
    let mut last_sys = Instant::now();
    loop {
        let accept_mic = controls.accepts(true, false);
        let accept_sys = controls.accepts(false, false);
        // WASAPI can stop emitting packets completely when the caller stops talking.
        // Also finalize the previous turn immediately on pause, before skipping input.
        if mic_vad.speaking && (!accept_mic || last_mic.elapsed() > Duration::from_millis(350)) {
            flush_vad(&mut mic_vad, last_mic.duration_since(origin).as_millis() as i64, AudioSource::Microphone, "you", &your_name, speaker_id_enabled.then_some(&mut mic_tracker), &job_tx);
        }
        if sys_vad.speaking && (!accept_sys || last_sys.elapsed() > Duration::from_millis(350)) {
            flush_vad(&mut sys_vad, last_sys.duration_since(origin).as_millis() as i64, AudioSource::System, "spk_1", "Speaker", Some(&mut sys_tracker), &job_tx);
        }
        match frame_rx.recv_timeout(Duration::from_millis(50)) {
            Ok((source, frame)) => {
                let mic = source == AudioSource::Microphone;
                // The producer already filtered dictation. Checking the live
                // key here would misclassify blocks waiting in the queue.
                if mic && frame.is_empty() {
                    flush_vad(&mut mic_vad, last_mic.duration_since(origin).as_millis() as i64,
                        AudioSource::Microphone, "you", &your_name,
                        speaker_id_enabled.then_some(&mut mic_tracker), &job_tx);
                    continue;
                }
                if !controls.accepts(mic, false) {
                    continue;
                }
                if mic { last_mic = Instant::now(); } else { last_sys = Instant::now(); }
                let elapsed = origin.elapsed().as_millis() as i64;
                match source {
                    AudioSource::Microphone => push_vad(
                        &mut mic_vad,
                        &frame,
                        elapsed,
                        AudioSource::Microphone,
                        "you",
                        &your_name,
                        speaker_id_enabled.then_some(&mut mic_tracker),
                        &job_tx,
                    ),
                    AudioSource::System => push_vad(
                        &mut sys_vad,
                        &frame,
                        elapsed,
                        AudioSource::System,
                        "spk_1",
                        "Speaker",
                        Some(&mut sys_tracker),
                        &job_tx,
                    ),
                }
            }
            Err(RecvTimeoutError::Timeout) if stop.load(Ordering::Relaxed) => break,
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    flush_vad(
        &mut mic_vad,
        origin.elapsed().as_millis() as i64,
        AudioSource::Microphone,
        "you",
        &your_name,
        speaker_id_enabled.then_some(&mut mic_tracker),
        &job_tx,
    );
    flush_vad(
        &mut sys_vad,
        origin.elapsed().as_millis() as i64,
        AudioSource::System,
        "spk_1",
        "Speaker",
        Some(&mut sys_tracker),
        &job_tx,
    );
    drop(job_tx);
    if let Some(handle) = transcribe_thread {
        let _ = handle.join();
    }

    // Voice features live in memory for this session only.
    let _ = manager
        .store
        .lock()
        .unwrap()
        .set_status(meeting_id, MeetingStatus::Processing);

    finalize_meeting(&app, &manager, meeting_id, started_at);
}

fn transcribe_loop(
    app: AppHandle,
    meeting_id: i64,
    your_name: String,
    job_rx: mpsc::Receiver<TranscribeJob>,
    stop: Arc<AtomicBool>,
) {
    let Some(manager) = app.try_state::<Arc<MeetingManager>>() else {
        return;
    };
    let Some(transcription) = app.try_state::<Arc<TranscriptionManager>>() else {
        return;
    };
    let speakers = Arc::new(Mutex::new(HashMap::from([(
        "you".to_string(),
        your_name.clone(),
    )])));

    while let Ok(job) = job_rx.recv() {
        if job.audio.len() < FRAME_SAMPLES * 8 {
            continue;
        }
        match transcription.transcribe(job.audio) {
            Ok(text) => {
                let text = text.trim().to_string();
                if text.is_empty() {
                    continue;
                }
                let mut speaker_name = job.speaker_name.clone();
                {
                    let mut map = speakers.lock().unwrap();
                    if job.source == AudioSource::System {
                        map.entry(job.speaker_id.clone())
                            .or_insert_with(|| job.speaker_name.clone());
                        diarize::apply_context_names(&mut map, &job.speaker_id, &text);
                    }
                    if let Some(name) = map.get(&job.speaker_id) {
                        speaker_name = name.clone();
                    }
                }
                let utterance_id = match manager.store.lock().unwrap().insert_utterance(
                    meeting_id,
                    &job.speaker_id,
                    &speaker_name,
                    job.source,
                    job.start_ms,
                    job.end_ms,
                    &text,
                ) {
                    Ok(id) => id,
                    Err(err) => {
                        warn!("Failed to store utterance: {err}");
                        continue;
                    }
                };
                let _ = manager.store.lock().unwrap().upsert_speaker(
                    meeting_id,
                    &job.speaker_id,
                    &speaker_name,
                );
                let utterance = MeetingUtterance {
                    id: utterance_id,
                    meeting_id,
                    speaker_id: job.speaker_id,
                    speaker_name,
                    source: job.source,
                    start_ms: job.start_ms,
                    end_ms: job.end_ms,
                    text,
                };
                // Commit the append-only journal even with no active webview.
                // The SQLite row remains authoritative when the journal is unavailable.
                if let Err(err) = crate::flow::flow_append(app.clone(), meeting_id, serde_json::json!({
                    "kind": "transcript",
                    "utteranceId": utterance.id,
                    "text": utterance.text,
                    "source": utterance.source,
                    "speaker": utterance.speaker_name,
                    "startMs": utterance.start_ms,
                    "endMs": utterance.end_ms,
                })) {
                    warn!("Meeting {meeting_id} transcript journal failed: {err}");
                }
                let _ = MeetingUtteranceEvent { utterance }.emit(&app);
            }
            Err(err) => {
                if stop.load(Ordering::Relaxed) {
                    warn!("Meeting transcription failed during shutdown: {err}");
                } else {
                    warn!("Meeting transcription failed: {err}");
                }
            }
        }
    }
}

fn finalize_meeting(app: &AppHandle, manager: &MeetingManager, meeting_id: i64, started_at: i64) {
    let meeting = match manager.store.lock().unwrap().get_meeting(meeting_id) {
        Ok(meeting) => meeting,
        Err(err) => {
            warn!("Could not load meeting {meeting_id} to finalize: {err}");
            return;
        }
    };
    let notes = notes::extract(&meeting.utterances);
    let ended_at = started_at
        + meeting
            .utterances
            .iter()
            .map(|u| u.end_ms)
            .max()
            .unwrap_or(now_ms() - started_at);
    let ended_at = ended_at.max(now_ms());
    if let Err(err) = manager.store.lock().unwrap().finish_meeting(meeting_id, ended_at, &notes) {
        warn!("Could not save initial meeting notes for {meeting_id}: {err}");
    }
    if let Ok(record) = manager.get_meeting(meeting_id) {
        let _ = crate::meeting::types::MeetingStateEvent { meeting: record }.emit(app);
    }
    if meeting.utterances.is_empty() || crate::provider::shutting_down() {
        return;
    }
    let focus = manager.preference("summary_focus").ok().flatten().unwrap_or_default();
    // Never wait for the language model while the capture worker is joining.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let cloud = crate::provider::cloud_enabled(meeting_id, false);
        let mut body = notes::request(&meeting.utterances, cloud);
        notes::apply_summary_focus(&mut body, &focus);
        let Ok(reply) = crate::provider::chat(&app, meeting_id, body.clone(), if cloud { 110000 } else { 45000 }).await else {return};
        let Some(updated) = notes::refine(&meeting.utterances, &notes, &body, &reply) else {return};
        if crate::provider::shutting_down() {return}
        let Some(manager) = app.try_state::<Arc<MeetingManager>>() else {return};
        let store = manager.store.lock().unwrap();
        if store.finish_meeting(meeting_id, ended_at, &updated).is_ok() {
            if let Ok(record) = store.get_meeting(meeting_id) {
                let _ = crate::meeting::types::MeetingStateEvent {meeting:record}.emit(&app);
            }
        }
    });
}

fn push_vad(
    vad: &mut SourceVad,
    frame: &[f32],
    elapsed_ms: i64,
    source: AudioSource,
    speaker_id: &str,
    speaker_name: &str,
    tracker: Option<&mut SpeakerTracker>,
    job_tx: &mpsc::Sender<TranscribeJob>,
) {
    let voiced = energy(frame) > ENERGY_THRESHOLD;
    if voiced {
        if !vad.speaking {
            vad.speaking = true;
            vad.start_ms = elapsed_ms.saturating_sub(30);
            vad.buffer.clear();
        }
        vad.hangover = HANGOVER_FRAMES;
        vad.buffer.extend_from_slice(frame);
        if vad.buffer.len() >= MAX_SPEECH_FRAMES * FRAME_SAMPLES {
            emit_job(
                vad,
                elapsed_ms,
                source,
                speaker_id,
                speaker_name,
                tracker,
                job_tx,
            );
            vad.speaking = true;
            vad.start_ms = elapsed_ms;
        }
        return;
    }

    if vad.speaking {
        if vad.hangover > 0 {
            vad.hangover -= 1;
            vad.buffer.extend_from_slice(frame);
            return;
        }
        emit_job(
            vad,
            elapsed_ms,
            source,
            speaker_id,
            speaker_name,
            tracker,
            job_tx,
        );
    }
}

fn flush_vad(
    vad: &mut SourceVad,
    elapsed_ms: i64,
    source: AudioSource,
    speaker_id: &str,
    speaker_name: &str,
    tracker: Option<&mut SpeakerTracker>,
    job_tx: &mpsc::Sender<TranscribeJob>,
) {
    if vad.speaking || !vad.buffer.is_empty() {
        emit_job(
            vad,
            elapsed_ms,
            source,
            speaker_id,
            speaker_name,
            tracker,
            job_tx,
        );
    }
}

fn emit_job(
    vad: &mut SourceVad,
    elapsed_ms: i64,
    source: AudioSource,
    speaker_id: &str,
    speaker_name: &str,
    tracker: Option<&mut SpeakerTracker>,
    job_tx: &mpsc::Sender<TranscribeJob>,
) {
    if vad.buffer.len() < MIN_SPEECH_FRAMES * FRAME_SAMPLES {
        vad.speaking = false;
        vad.buffer.clear();
        return;
    }
    let audio = std::mem::take(&mut vad.buffer);
    // `speaker_id` doubles as the seed label for this tracker's very first
    // voice ("you" for the mic, "spk_1" for system audio) when a tracker is
    // supplied; with no tracker it's just used verbatim (mic when speaker-ID
    // clustering is off).
    let (speaker_id, speaker_name) = if let Some(tracker) = tracker {
        let id = tracker.assign(&audio, speaker_id);
        let name = if id == "you" {
            speaker_name.to_string()
        } else {
            diarize::default_remote_name(&id)
        };
        (id, name)
    } else {
        (speaker_id.to_string(), speaker_name.to_string())
    };
    let job = TranscribeJob {
        source,
        speaker_id,
        speaker_name,
        start_ms: vad.start_ms,
        end_ms: elapsed_ms,
        audio,
    };
    vad.speaking = false;
    vad.hangover = 0;
    let _ = job_tx.send(job);
}

fn energy(frame: &[f32]) -> f32 {
    if frame.is_empty() {
        return 0.0;
    }
    (frame.iter().map(|s| s * s).sum::<f32>() / frame.len() as f32).sqrt()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
