use crate::meeting::{control::Controls, types::MeetingControl};
use crate::meeting::capture::{self, CaptureHandle};
use crate::meeting::diarize::{self, SpeakerTracker};
use crate::meeting::notes;
use crate::meeting::refine_audio::{AudioRecheck, Review};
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
const MIN_VOICE_SAMPLES: usize = 4 * FRAME_SAMPLES; // Ignore isolated clicks.
const PRE_ROLL_SAMPLES: usize = 3 * FRAME_SAMPLES; // Preserve softer consonants.
const MAX_SPEECH_SAMPLES: usize = 200 * FRAME_SAMPLES;
const PACKET_TIMEOUT: Duration = Duration::from_millis(250);
const ENERGY_THRESHOLD: f32 = 0.012;

#[derive(Default)]
enum SpeechPhase {
    #[default]
    Listening,
    Speaking,
    Gap { quiet: usize },
}

#[derive(Default)]
struct SourceVad {
    phase: SpeechPhase,
    joined_syllables: bool,
    voiced: usize,
    buffer: Vec<f32>,
    start_ms: i64,
    follows_cut: bool,
}

impl SourceVad {
    fn new() -> Self {
        Self::default()
    }

    // Commit longer turns on the first short breath. During a short
    // utterance keep a slightly longer pause for abbreviations and names.
    fn pause_samples(&self) -> usize {
        // A spelled name can contain several 300–400 ms gaps. Count
        // voiced frames too, so the gaps themselves do not shorten the
        // timeout midway through a group of letters.
        let frames = match self.buffer.len() / FRAME_SAMPLES {
            0..=119 if self.voiced <= 60 * FRAME_SAMPLES => 16, // 480 ms
            0..=79 => 8,   // 240 ms
            80..=149 => 5, // 150 ms
            _ => 4,        // 120 ms
        };
        frames * FRAME_SAMPLES
    }

    fn push(&mut self, frame: &[f32], elapsed_ms: i64) -> Option<Cut> {
        if frame.is_empty() {
            return None;
        }
        let active = energy(frame) > ENERGY_THRESHOLD;
        if matches!(self.phase, SpeechPhase::Listening) {
            if !active {
                // One silent frame already breaks continuity for the optional
                // second pass. Never join audio separated by a new turn.
                self.follows_cut = false;
                self.buffer.extend_from_slice(frame);
                let excess = self.buffer.len().saturating_sub(PRE_ROLL_SAMPLES);
                self.buffer.drain(..excess);
                return None;
            }
            let lead_ms = (self.buffer.len() + frame.len()) / 16;
            self.start_ms = elapsed_ms.saturating_sub(lead_ms as i64).max(0);
        }
        self.buffer.extend_from_slice(frame);
        if active {
            if matches!(self.phase, SpeechPhase::Gap { quiet } if quiet >= 8 * FRAME_SAMPLES) {
                self.joined_syllables = true;
            }
            self.phase = SpeechPhase::Speaking;
            self.voiced += frame.len();
            if self.buffer.len() >= MAX_SPEECH_SAMPLES {
                return self.finish(true);
            }
        } else {
            let quiet = frame.len() + match self.phase {
                SpeechPhase::Gap { quiet } => quiet,
                _ => 0,
            };
            self.phase = SpeechPhase::Gap { quiet };
            if quiet >= self.pause_samples() {
                return self.finish(false);
            }
        }
        None
    }

    fn finish(&mut self, forced: bool) -> Option<Cut> {
        let mut turn = std::mem::take(self);
        if turn.voiced < MIN_VOICE_SAMPLES {
            return None;
        }
        self.follows_cut = forced;
        // Waiting for another syllable must not change the decoder input
        // when none arrives. Keep internal pauses, trim only the quiet tail.
        if let SpeechPhase::Gap { quiet } = turn.phase {
            let tail_frames = if turn.joined_syllables { 16 } else { 8 };
            let excess = quiet.saturating_sub(tail_frames * FRAME_SAMPLES);
            turn.buffer.truncate(turn.buffer.len() - excess);
        }
        let samples = turn.buffer.len();
        // WASAPI can stop sending packets immediately after a syllable.
        // Pad only the ASR buffer. Audio timestamps and the second pass
        // still use the original length.
        if samples < 20 * FRAME_SAMPLES {
            turn.buffer.resize(20 * FRAME_SAMPLES, 0.);
        }
        Some(Cut {
            audio: turn.buffer,
            start_ms: turn.start_ms,
            samples,
            forced,
            follows_cut: turn.follows_cut,
        })
    }
}

struct Cut {
    audio: Vec<f32>,
    start_ms: i64,
    samples: usize,
    forced: bool,
    follows_cut: bool,
}

struct TranscribeJob {
    source: AudioSource,
    speaker_id: String,
    speaker_name: String,
    start_ms: i64,
    end_ms: i64,
    cut: Cut,
}

struct LiveSession {
    recheck: Arc<AudioRecheck>,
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

    pub(crate) fn recheck(&self, id: i64) -> Option<Arc<AudioRecheck>> {
        self.session.lock().ok()?.as_ref()
            .filter(|live| live.meeting_id == id)
            .map(|live| live.recheck.clone())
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

    pub fn assistant(&self, meeting_id: i64, choice: Option<(bool,bool)>) -> Result<bool, String> {
        // Hold the live session lock across the check and update so a stale
        // request cannot alter the provider used for a completed meeting.
        let session = self.session.lock().unwrap();
        let active = session.as_ref().map(|live| live.meeting_id);
        crate::meeting::control::require_active(active, meeting_id)?;
        if let Some((use_codex,automatic)) = choice {
            if let Some(live) = session.as_ref() {
                live.recheck.set_upload(false);
            }
            crate::provider::configure(meeting_id, use_codex, automatic);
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

    pub(crate) fn summary_focus(&self, id: i64, change: Option<&str>) -> Result<String, String> {
        // Serialize the last edit with stop, which takes the same session lock.
        let session = self.session.lock().unwrap();
        crate::meeting::control::require_active(session.as_ref().map(|live| live.meeting_id), id)?;
        let store = self.store.lock().unwrap();
        if let Some(value) = change {
            store.set_summary_focus(id, value).map_err(|e| e.to_string())?;
        }
        store.summary_focus(id).map_err(|e| e.to_string())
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
            capture::FrameSender::new(frame_tx, controls.clone()),
        )
        .map_err(|e| e.to_string())?;

        let meeting_id = match self
            .store
            .lock()
            .unwrap()
            .create_with_focus(&title, &your_name, started_at, options.summary_focus.as_deref().unwrap_or(""))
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
        let refine_audio = options.refine_audio.unwrap_or(false);
        let recheck = Arc::new(AudioRecheck::new(meeting_id));
        let worker_recheck = recheck.clone();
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
                    refine_audio,
                    worker_recheck,
                    options.summary_mode,
                );
            })
            .map_err(|e| e.to_string())?;

        crate::provider::configure(meeting_id, options.use_codex, options.automatic_codex);
        *session_guard = Some(LiveSession {
            recheck,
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
        session.recheck.close();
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
    refine_audio: bool,
    recheck: Arc<AudioRecheck>,
    summary_mode: Option<String>,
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
    let transcribe_recheck = recheck.clone();
    let transcribe_thread = thread::Builder::new()
        .name("meeting-transcribe".into())
        .spawn(move || {
            transcribe_loop(
                transcribe_app,
                meeting_id,
                transcribe_your_name,
                job_rx,
                transcribe_stop,
                refine_audio,
                transcribe_recheck,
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
    let origin = recheck.origin;

    let mut last_mic = Instant::now();
    let mut last_sys = Instant::now();
    loop {
        recheck.purge();
        let accept_mic = controls.accepts(true, false);
        let accept_sys = controls.accepts(false, false);
        // WASAPI can stop emitting packets completely when the caller stops talking.
        // Also finalize the previous turn immediately on pause, before skipping input.
        if !accept_mic || last_mic.elapsed() > PACKET_TIMEOUT {
            flush_vad(&mut mic_vad, last_mic.duration_since(origin).as_millis() as i64, AudioSource::Microphone, "you", &your_name, speaker_id_enabled.then_some(&mut mic_tracker), &job_tx);
        }
        if !accept_sys || last_sys.elapsed() > PACKET_TIMEOUT {
            flush_vad(&mut sys_vad, last_sys.duration_since(origin).as_millis() as i64, AudioSource::System, "spk_1", "Speaker", Some(&mut sys_tracker), &job_tx);
        }
        match frame_rx.recv_timeout(Duration::from_millis(50)) {
            Ok((source, frame)) => {
                let mic = source == AudioSource::Microphone;
                // The producer already filtered dictation. Checking the live
                // key here would misclassify blocks waiting in the queue.
                if frame.is_empty() {
                    if mic {
                        flush_vad(&mut mic_vad, last_mic.duration_since(origin).as_millis() as i64,
                            AudioSource::Microphone, "you", &your_name,
                            speaker_id_enabled.then_some(&mut mic_tracker), &job_tx);
                    } else {
                        flush_vad(&mut sys_vad, last_sys.duration_since(origin).as_millis() as i64,
                            AudioSource::System, "spk_1", "Speaker", Some(&mut sys_tracker), &job_tx);
                    }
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
    let corrections = transcribe_thread
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();

    // Voice features live in memory for this session only.
    let _ = manager
        .store
        .lock()
        .unwrap()
        .set_status(meeting_id, MeetingStatus::Processing);

    finalize_meeting(&app, &manager, meeting_id, started_at, corrections, summary_mode);
}

fn transcribe_loop(
    app: AppHandle,
    meeting_id: i64,
    your_name: String,
    job_rx: mpsc::Receiver<TranscribeJob>,
    stop: Arc<AtomicBool>,
    refine_audio: bool,
    recheck: Arc<AudioRecheck>,
) -> HashMap<i64, String> {
    let Some(manager) = app.try_state::<Arc<MeetingManager>>() else {
        return HashMap::new();
    };
    let Some(transcription) = app.try_state::<Arc<TranscriptionManager>>() else {
        return HashMap::new();
    };
    let mut review = refine_audio.then(Review::default);
    let speakers = Arc::new(Mutex::new(HashMap::from([(
        "you".to_string(),
        your_name.clone(),
    )])));

    while let Ok(job) = job_rx.recv() {
        let saved = job.cut.audio[..job.cut.samples].to_vec();
        match transcription.transcribe(job.cut.audio) {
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
                // Register the audio before the webview can request it by utterance ID.
                recheck.remember(&utterance, &saved);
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
                let event = MeetingUtteranceEvent { utterance };
                let _ = event.emit(&app);
                if let Some(review) = review.as_mut() {
                    // First publish the ordinary turn. Extra decoding is local,
                    // never forwarded to the live flow and never saved as audio.
                    review.observe(
                        &event.utterance,
                        &saved,
                        job.cut.follows_cut,
                        job.cut.forced,
                        |clip| transcription.transcribe(clip).ok(),
                    );
                }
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
    review.map(Review::into_notes).unwrap_or_default()
}

fn finalize_meeting(
    app: &AppHandle,
    manager: &MeetingManager,
    meeting_id: i64,
    started_at: i64,
    mut corrections: HashMap<i64, String>,
    summary_mode: Option<String>,
) {
    let mut meeting = match manager.store.lock().unwrap().get_meeting(meeting_id) {
        Ok(meeting) => meeting,
        Err(err) => {
            warn!("Could not load meeting {meeting_id} to finalize: {err}");
            return;
        }
    };
    // This is a detached copy for the protocol. Never replace SQLite rows,
    // exported utterances, journal entries or text already seen by scenarios.
    for row in &mut meeting.utterances {
        if let Some(text) = corrections.remove(&row.id) {
            row.text = text;
        }
    }
    let focus = meeting.notes.summary_focus.clone();
    let mut notes = notes::extract(&meeting.utterances);
    notes.summary_focus = focus.clone();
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
    // Never wait for the language model while the capture worker is joining.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // Capture and storage are already finished. Asking cannot extend recording.
        let cloud = match summary_mode.as_deref() {
            Some("cloud") => true,
            Some("ask") => {
                let handle = app.clone();
                let title = meeting.title.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
                    handle.dialog().message(format!("Отправить текст встречи «{title}» в Codex для итогов? Звук останется локально."))
                        .title("HandyMeet · Итоги встречи")
                        .buttons(MessageDialogButtons::OkCancelCustom("Отправить в Codex".into(),"Локально".into()))
                        .blocking_show()
                }).await.unwrap_or(false)
            }
            _ => false,
        };
        if crate::provider::shutting_down() {return}
        let mut body = notes::request(&meeting.utterances, cloud);
        notes::apply_summary_focus(&mut body, &focus);
        let Ok(reply) = crate::provider::summarize(body.clone(),cloud).await else {return};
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
    if let Some(cut) = vad.push(frame, elapsed_ms) {
        emit_job(cut, elapsed_ms, source, speaker_id, speaker_name, tracker, job_tx);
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
    // Pause, mute, dictation and end of capture also clear the pre-roll.
    if let Some(cut) = vad.finish(false) {
        emit_job(cut, elapsed_ms, source, speaker_id, speaker_name, tracker, job_tx);
    }
}

fn emit_job(
    cut: Cut,
    elapsed_ms: i64,
    source: AudioSource,
    speaker_id: &str,
    speaker_name: &str,
    tracker: Option<&mut SpeakerTracker>,
    job_tx: &mpsc::Sender<TranscribeJob>,
) {
    // `speaker_id` doubles as the seed label for this tracker's very first
    // voice ("you" for the mic, "spk_1" for system audio) when a tracker is
    // supplied; with no tracker it's just used verbatim (mic when speaker-ID
    // clustering is off).
    let (speaker_id, speaker_name) = if let Some(tracker) = tracker {
        let id = tracker.assign(&cut.audio[..cut.samples], speaker_id);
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
        start_ms: cut.start_ms,
        end_ms: elapsed_ms,
        cut,
    };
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

#[cfg(test)]
mod speech_tests {
    use super::*;

    fn frames(vad: &mut SourceVad, tx: &mpsc::Sender<TranscribeJob>, at: &mut i64, count: usize, amplitude: f32) {
        for _ in 0..count {
            *at += 30;
            push_vad(vad, &[amplitude; FRAME_SAMPLES], *at, AudioSource::System, "s", "Test", None, tx);
        }
    }

    fn close(vad: &mut SourceVad, tx: &mpsc::Sender<TranscribeJob>, at: i64) {
        flush_vad(vad, at, AudioSource::System, "s", "Test", None, tx);
    }

    #[test]
    fn short_spoken_term_survives_an_abrupt_loopback_stop_once() {
        let (tx, rx) = mpsc::channel();
        let mut vad = SourceVad::new();
        let mut at = 0;
        frames(&mut vad, &tx, &mut at, 6, 0.4);
        close(&mut vad, &tx, at);
        close(&mut vad, &tx, at);
        let job = rx.try_recv().expect("keep a 180 ms term when loopback goes idle");
        assert_eq!((job.start_ms, job.end_ms), (0, 180));
        assert_eq!(job.cut.audio.iter().filter(|&&x|x == 0.4).count(), 6 * FRAME_SAMPLES);
        assert!(job.cut.audio.len() >= 8 * FRAME_SAMPLES);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn a_click_does_not_make_a_turn() {
        let (tx, rx) = mpsc::channel();
        let mut vad = SourceVad::new();
        let mut at = 0;
        frames(&mut vad, &tx, &mut at, 1, 0.4);
        frames(&mut vad, &tx, &mut at, 18, 0.0);
        close(&mut vad, &tx, at);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn waiting_for_a_letter_does_not_pad_the_decoder_or_cut_speech() {
        let (tx, rx) = mpsc::channel();
        let mut vad = SourceVad::new();
        let mut at = 0;
        frames(&mut vad, &tx, &mut at, 30, 0.4);
        frames(&mut vad, &tx, &mut at, 16, 0.);
        let job=rx.try_recv().unwrap();
        assert_eq!(job.cut.samples, 38 * FRAME_SAMPLES);
        assert_eq!(job.cut.audio.len(), job.cut.samples);
        assert_eq!(job.cut.audio.iter().filter(|&&v| v==0.4).count(),30*FRAME_SAMPLES);
    }

    #[test]
    fn four_short_syllables_survive_spelling_pauses_but_not_a_new_turn() {
        let (tx, rx) = mpsc::channel();
        let mut vad = SourceVad::new();
        let mut at = 0;
        for pause in [9, 12, 11] {
            frames(&mut vad, &tx, &mut at, 8, 0.3);
            frames(&mut vad, &tx, &mut at, pause, 0.0);
            assert!(rx.try_recv().is_err(), "split at a letter boundary");
        }
        frames(&mut vad, &tx, &mut at, 10, 0.3);
        frames(&mut vad, &tx, &mut at, 18, 0.0);
        let job = rx.try_recv().expect("finish the acronym");
        assert_eq!(job.cut.audio.iter().filter(|&&x| x == 0.3).count(), 34 * FRAME_SAMPLES);
        // When previously separate syllables are joined, keep the full
        // closing gap for the decoder to hear the last repeated letter.
        assert!(job.cut.audio.ends_with(&[0.0; 16 * FRAME_SAMPLES]));
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn long_speech_closes_at_a_short_natural_gap() {
        let (tx, rx) = mpsc::channel();
        let mut vad = SourceVad::new();
        let mut at = 0;
        frames(&mut vad, &tx, &mut at, 100, 0.3);
        frames(&mut vad, &tx, &mut at, 5, 0.0);
        let job = rx.try_recv().expect("ready after a 150 ms pause");
        assert_eq!(job.end_ms, at);
        assert_eq!(job.cut.audio.iter().filter(|&&x| x==0.3).count(),100*FRAME_SAMPLES);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn soft_onset_is_kept_but_never_crosses_a_dictation_boundary() {
        let (tx, rx) = mpsc::channel();
        let mut vad = SourceVad::new();
        let mut at = 0;
        frames(&mut vad, &tx, &mut at, 3, 0.007);
        close(&mut vad, &tx, at);
        frames(&mut vad, &tx, &mut at, 2, 0.005);
        frames(&mut vad, &tx, &mut at, 24, 0.3);
        frames(&mut vad, &tx, &mut at, 4, 0.0);
        frames(&mut vad, &tx, &mut at, 9, 0.3);
        close(&mut vad, &tx, at);
        let job = rx.try_recv().unwrap();
        assert_eq!(job.start_ms, 90);
        assert_eq!(job.cut.audio.iter().filter(|&&x| x==0.005).count(),2*FRAME_SAMPLES);
        assert!(!job.cut.audio.contains(&0.007));
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn nearby_breath_prevents_a_midterm_cut_at_six_seconds() {
        let (tx, rx) = mpsc::channel();
        let mut vad = SourceVad::new();
        let mut at = 0;
        frames(&mut vad, &tx, &mut at, 97, 0.3);
        frames(&mut vad, &tx, &mut at, 5, 0.);
        frames(&mut vad, &tx, &mut at, 124, 0.3);
        close(&mut vad, &tx, at);
        let jobs:Vec<_> = rx.try_iter().collect();
        assert_eq!(jobs.len(), 2);
        assert_eq!(jobs[0].end_ms, 3060);
        assert!(!jobs.iter().any(|j| j.cut.forced || j.cut.follows_cut));
    }

    #[test]
    fn pause_resets_second_pass_at_an_exact_cut() {
        let (tx, rx) = mpsc::channel();
        let mut vad = SourceVad::new();
        let mut at = 0;
        frames(&mut vad, &tx, &mut at, 200, 0.3);
        close(&mut vad, &tx, at);
        frames(&mut vad, &tx, &mut at, 8, 0.25);
        close(&mut vad, &tx, at);
        let jobs:Vec<_> = rx.try_iter().collect();
        assert!(jobs[0].cut.forced);
        assert!(!jobs[1].cut.follows_cut);
    }

    #[test]
    fn forced_cut_preserves_the_tail_without_duplication() {
        let (tx, rx) = mpsc::channel();
        let mut vad = SourceVad::new();
        let mut at = 0;
        frames(&mut vad, &tx, &mut at, 206, 0.3);
        close(&mut vad, &tx, at);
        let jobs:Vec<_> = rx.try_iter().collect();
        assert_eq!(jobs.len(),2);
        assert_eq!(jobs[1].start_ms,jobs[0].end_ms);
        assert_eq!(jobs[1].end_ms,at);
        assert_eq!(jobs.iter().flat_map(|j| j.cut.audio.iter()).filter(|&&x|x==0.3).count(),206*FRAME_SAMPLES);
    }
}
