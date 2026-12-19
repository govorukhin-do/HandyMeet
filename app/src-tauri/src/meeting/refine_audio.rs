//! Local checks for split words in notes and term lookups during a meeting.
//! Both paths preserve the original transcript. Audio stays in memory.
use super::types::{AudioSource, MeetingUtterance};
use std::collections::HashMap;

struct Previous {
    id: i64,
    speaker: String,
    text: String,
    end_ms: i64,
    audio: Vec<f32>,
}

#[derive(Default)]
pub(crate) struct Review {
    // Each input can keep at most the immediately preceding hard cut in RAM.
    microphone: Option<Previous>,
    system: Option<Previous>,
    notes: HashMap<i64, String>,
}

impl Review {
    pub(crate) fn observe(
        &mut self,
        line: &MeetingUtterance,
        audio: &[f32],
        follows_cut: bool,
        forced: bool,
        recognize: impl FnOnce(Vec<f32>) -> Option<String>,
    ) {
        let slot = match line.source {
            AudioSource::Microphone => &mut self.microphone,
            AudioSource::System => &mut self.system,
        };
        let previous = slot.take();
        if let Some(mut left) = previous.filter(|last| {
            follows_cut
                && line.speaker_id == last.speaker
                && line.start_ms.abs_diff(last.end_ms) < 90
                && !self.notes.contains_key(&last.id)
                && seam(&last.text, &line.text).is_some()
        }) {
            left.audio.extend_from_slice(audio);
            if let Some(result) = recognize(left.audio) {
                if let Some((a, b)) = stitch(&left.text, &line.text, result.trim()) {
                    self.notes.insert(left.id, a);
                    self.notes.insert(line.id, b);
                }
            }
        }
        if forced && !self.notes.contains_key(&line.id) {
            *slot = Some(Previous {
                id: line.id,
                speaker: line.speaker_id.clone(),
                text: line.text.clone(),
                end_ms: line.end_ms,
                audio: audio.to_vec(),
            });
        }
    }

    pub(crate) fn into_notes(self) -> HashMap<i64, String> {
        self.notes
    }
}

// A second decoding can hallucinate corrections to names, dates and numbers.
// Accept just one alphabetic join at the seam with everything else unchanged,
// allowing for a spurious sentence boundary or capital initial on the right.
fn seam<'a>(left: &'a str, right: &'a str) -> Option<(&'a str, &'a str, &'a str)> {
    let left = left.strip_suffix('.').unwrap_or(left);
    let first = left.split_whitespace().next_back()?;
    let second = right.split_whitespace().next()?;
    let tail = right.strip_prefix(second)?;
    if tail.trim().is_empty()
        || first.chars().count() < 3
        || second.chars().count() < 3
        || !first.chars().chain(second.chars()).all(char::is_alphabetic)
    {
        return None;
    }
    Some((left, second, tail))
}

fn stitch(left: &str, right: &str, joined: &str) -> Option<(String, String)> {
    let (left, second, tail) = seam(left, right)?;
    let word = joined.strip_suffix(tail)?;
    let suffix = word.strip_prefix(left)?;
    if suffix != second {
        let mut letters = second.chars();
        let initial = letters.next()?;
        if !initial.is_uppercase()
            || suffix != format!("{}{}", initial.to_lowercase(), letters.as_str())
        {
            return None;
        }
    }
    Some((word.to_owned(), tail.trim_start().to_owned()))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn second_pass_accepts_only_a_confirmed_join_at_the_cut() {
        let joined = stitch(
            "Мы обсудим токени.",
            "Зацию в среду.",
            "Мы обсудим токенизацию в среду.",
        );
        assert_eq!(
            joined,
            Some(("Мы обсудим токенизацию".into(), "в среду.".into()))
        );
        assert!(stitch(
            "Мы обсудим токени.",
            "Зацию в среду.",
            "Мы обсудим токенизацию в пятницу."
        )
        .is_none());
        assert!(stitch("Им нужна до", "Ставка 7%", "Им нужна доставка 9%").is_none());
        assert!(stitch("Как за", "Брать?", "Как за брать?").is_none());
        assert!(stitch("Цена 1", "200 рублей", "Цена 1200 рублей").is_none());
        assert!(stitch("Можно за", "Брать?", "").is_none());
    }

    #[test]
    fn no_changes_to_middle_of_words_or_punctuation_away_from_the_seam() {
        assert_eq!(
            stitch(
                "Есть API, нужен микросер",
                "Вис для отчётов.",
                "Есть API, нужен микросервис для отчётов."
            ),
            Some(("Есть API, нужен микросервис".into(), "для отчётов.".into()))
        );
        assert!(stitch(
            "Есть API, нужен микросер",
            "Вис для отчётов.",
            "Есть API, нужен микросервис для отчетов."
        )
        .is_none());
    }

    fn line(id: i64, text: &str) -> MeetingUtterance {
        MeetingUtterance {
            id,
            meeting_id: 1,
            speaker_id: "s".into(),
            speaker_name: "Test".into(),
            source: AudioSource::System,
            start_ms: (id - 1) * 6000,
            end_ms: id * 6000,
            text: text.into(),
        }
    }

    #[test]
    fn only_the_same_channel_is_joined_and_originals_survive() {
        let mut review = Review::default();
        let a = line(1, "Новый микросер");
        let b = line(2, "Вис готов.");
        let mic = MeetingUtterance {
            source: AudioSource::Microphone,
            ..line(3, "Голос")
        };
        review.observe(&a, &[0.1], false, true, |_| unreachable!());
        review.observe(&mic, &[0.25], true, false, |_| unreachable!());
        review.observe(&b, &[0.2], true, false, |joined| {
            assert_eq!(joined, vec![0.1, 0.2]);
            Some("Новый микросервис готов.".into())
        });
        let notes = review.into_notes();
        assert_eq!(notes[&1], "Новый микросервис");
        assert_eq!(notes[&2], "готов.");
        assert_eq!(a.text, "Новый микросер");
        assert_eq!(b.text, "Вис готов.");
    }

    #[test]
    fn pause_speaker_switch_error_and_missing_audio_do_not_change_notes() {
        for (follows_cut, row) in [
            (false, line(2, "Вис готов.")),
            (
                true,
                MeetingUtterance {
                    speaker_id: "different".into(),
                    ..line(2, "Вис готов.")
                },
            ),
            (true, line(3, "Вис готов.")),
        ] {
            let mut review = Review::default();
            review.observe(
                &line(1, "Новый микросер"),
                &[0.1],
                false,
                true,
                |_| unreachable!(),
            );
            review.observe(&row, &[0.2], follows_cut, false, |_| unreachable!());
            assert!(review.into_notes().is_empty());
        }
        let mut review = Review::default();
        review.observe(
            &line(1, "Новый микросер"),
            &[0.1],
            false,
            true,
            |_| unreachable!(),
        );
        review.observe(&line(2, "Вис готов."), &[0.2], true, false, |_| {
            None
        });
        assert!(review.into_notes().is_empty());
    }
    #[test]
    fn avoid_a_second_decoding_for_numbers_and_sentence_ends() {
        for (a, b) in [
            ("Сверим 100", "200 рублей"),
            ("Уже готово?", "Можно проверять."),
            ("Они договорились про", "Отчёт."),
        ] {
            let mut review = Review::default();
            review.observe(&line(1, a), &[0.2], false, true, |_| unreachable!());
            review.observe(&line(2, b), &[0.2], true, false, |_| {
                panic!("no possible join")
            });
            assert!(review.into_notes().is_empty());
        }
    }
}

use std::collections::VecDeque;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use transcribe_cpp::{
    Backend, Model, ModelOptions, RunExtension, RunOptions, Session, SessionOptions,
    WhisperRunOptions,
};

const RATE: usize = 16_000;
const WINDOW_MS: i64 = 60_000;
const MAX_CLIP: usize = 15 * RATE;

struct VoicePart {
    id: i64,
    start: i64,
    end: i64,
    source: AudioSource,
    speaker: String,
    audio: Vec<f32>,
}

struct VoiceWindow {
    meeting_id: i64,
    parts: VecDeque<VoicePart>,
    samples: usize,
}

impl VoiceWindow {
    fn new(meeting_id: i64) -> Self {
        Self {
            meeting_id,
            parts: VecDeque::new(),
            samples: 0,
        }
    }

    fn purge(&mut self, now: i64) {
        // Concurrent sources can deliver clips out of timestamp order.
        self.parts.retain(|p| {
            if now.saturating_sub(p.start) >= WINDOW_MS {
                self.samples -= p.audio.len();
                return false;
            }
            true
        });
    }

    fn remember(&mut self, line: &MeetingUtterance, audio: &[f32], now: i64) {
        if line.meeting_id != self.meeting_id
            || audio.is_empty()
            || audio.len() > MAX_CLIP
            || now.saturating_sub(line.start_ms) >= WINDOW_MS
        {
            return;
        }
        self.purge(now);
        self.samples += audio.len();
        self.parts.push_back(VoicePart {
            id: line.id,
            start: line.start_ms,
            end: line.end_ms,
            speaker: line.speaker_id.clone(),
            source: line.source,
            audio: audio.to_vec(),
        });
        // Hard cap independent of clock precision: one minute per input.
        while self.samples > 2 * 60 * RATE {
            if let Some(old) = self.parts.pop_front() {
                self.samples -= old.audio.len();
            }
        }
    }

    fn clip(&mut self, meeting_id: i64, id: i64, now: i64) -> Vec<f32> {
        self.purge(now);
        if meeting_id != self.meeting_id {
            return Vec::new();
        }
        let Some(center) = self.parts.iter().position(|part| part.id == id) else {
            return Vec::new();
        };
        let target = &self.parts[center];
        let mut start = center;
        let mut end = center;
        let mut length = target.audio.len();
        // Treat a different speaker on this input as a hard boundary. Ignore
        // concurrent speech on the other input. Never truncate the selected word.
        for i in (0..center).rev() {
            let part = &self.parts[i];
            if part.source != target.source {
                continue;
            }
            let gap = self.parts[start].start.saturating_sub(part.end);
            if part.speaker != target.speaker
                || !(-250..=2000).contains(&gap)
                || length + part.audio.len() > MAX_CLIP
                || target.end - part.start > 15000
            {
                break;
            }
            start = i;
            length += part.audio.len();
        }
        for i in center + 1..self.parts.len() {
            let part = &self.parts[i];
            if part.source != target.source {
                continue;
            }
            let gap = part.start.saturating_sub(self.parts[end].end);
            if part.speaker != target.speaker
                || !(-250..=2000).contains(&gap)
                || length + part.audio.len() > MAX_CLIP
                || part.end - self.parts[start].start > 15000
            {
                break;
            }
            end = i;
            length += part.audio.len();
        }
        let mut clip = Vec::with_capacity(length);
        for part in self
            .parts
            .range(start..=end)
            .filter(|part| part.source == target.source)
        {
            clip.extend_from_slice(&part.audio);
        }
        clip
    }
}

fn transcribe_again(
    session: &mut Option<Session>,
    path: &Path,
    audio: &[f32],
    cancel: &transcribe_cpp::CancelToken,
) -> String {
    if audio.is_empty() || !path.is_file() {
        return String::new();
    }
    if session.is_none() {
        if crate::audio_toolkit::cpu_engine::init_cpu_backends().is_err() {
            return String::new();
        }
        let options = ModelOptions {
            backend: Backend::Cpu,
            ..Default::default()
        };
        let threads = std::thread::available_parallelism()
            .map(|n| (n.get() / 3).clamp(1, 3) as i32)
            .unwrap_or(1);
        *session = Model::load_with(path, &options)
            .and_then(|m| {
                m.session_with(&SessionOptions {
                    n_threads: threads,
                    ..Default::default()
                })
            })
            .ok();
    }
    let Some(decoder) = session.as_mut() else {
        return String::new();
    };
    if cancel.is_cancelled() {
        return String::new();
    }
    decoder.set_cancel_token(cancel);
    let opts = RunOptions {
        language: Some("ru".into()),
        family: Some(RunExtension::Whisper(WhisperRunOptions {
            condition_on_prev_tokens: Some(false),
            temperature: Some(0.),
            temperature_inc: Some(0.),
            ..Default::default()
        })),
        ..Default::default()
    };
    decoder
        .run(audio, &opts)
        .map(|r| r.text.trim().to_owned())
        .unwrap_or_default()
}

/// All state belongs to exactly one meeting. The capture thread never waits
/// for Whisper, and queued requests retain only identifiers until their turn.
pub(crate) struct AudioRecheck {
    upload: std::sync::atomic::AtomicBool,
    pub(crate) origin: Instant,
    window: Mutex<VoiceWindow>,
    decoder: Mutex<Option<Session>>,
    gate: Arc<tokio::sync::Semaphore>,
    cancel: transcribe_cpp::CancelToken,
}

impl AudioRecheck {
    pub(crate) fn new(id: i64) -> Self {
        Self {
            upload: false.into(),
            origin: Instant::now(),
            window: Mutex::new(VoiceWindow::new(id)),
            decoder: Mutex::default(),
            gate: Arc::new(tokio::sync::Semaphore::new(1)),
            cancel: transcribe_cpp::CancelToken::new(),
        }
    }
    fn now(&self) -> i64 {
        self.origin.elapsed().as_millis() as i64
    }
    pub(crate) fn purge(&self) {
        if let Ok(mut data) = self.window.try_lock() {
            data.purge(self.now());
        }
    }
    pub(crate) fn remember(&self, line: &MeetingUtterance, audio: &[f32]) {
        let mut window = self.window.lock().unwrap_or_else(|e| e.into_inner());
        if !self.gate.is_closed() {
            window.remember(line, audio, self.now());
        }
    }
    pub(crate) fn close(&self) {
        self.gate.close();
        self.cancel.cancel();
        let mut window = self.window.lock().unwrap_or_else(|e| e.into_inner());
        window.parts.clear();
        window.samples = 0;
    }
    pub(crate) async fn recognize(
        self: Arc<Self>,
        meeting_id: i64,
        utterance_id: i64,
        path: std::path::PathBuf,
    ) -> String {
        let Ok(Ok(permit)) = tokio::time::timeout(
            std::time::Duration::from_secs(6),
            self.gate.clone().acquire_owned(),
        )
        .await
        else {
            return String::new();
        };
        tauri::async_runtime::spawn_blocking(move || {
            let _permit = permit;
            let clip = self.window.lock().unwrap_or_else(|e| e.into_inner()).clip(
                meeting_id,
                utterance_id,
                self.now(),
            );
            if clip.is_empty() || self.gate.is_closed() {
                return String::new();
            }
            let Ok(mut decoder) = self.decoder.lock() else {
                return String::new();
            };
            let text = transcribe_again(&mut decoder, &path, &clip, &self.cancel);
            if self.gate.is_closed() {
                String::new()
            } else {
                text
            }
        })
        .await
        .unwrap_or_default()
    }
}
#[cfg(test)]
mod recheck_tests {
    use super::*;

    fn line(id: i64, speaker: &str, start_ms: i64) -> MeetingUtterance {
        MeetingUtterance {
            id,
            meeting_id: 23,
            source: AudioSource::System,
            speaker_id: speaker.into(),
            speaker_name: "".into(),
            start_ms,
            end_ms: start_ms + 500,
            text: "".into(),
        }
    }

    #[test]
    fn no_audio_from_another_meeting_speaker_or_input() {
        let mut window = VoiceWindow::new(23);
        let mut mic = line(2, "a", 900);
        mic.source = AudioSource::Microphone;
        for part in [
            line(1, "a", 0),
            mic,
            line(3, "a", 1800),
            line(4, "b", 2400),
            line(5, "a", 3000),
        ] {
            window.remember(&part, &[part.id as f32; 8000], 4000);
        }
        assert!(window.clip(22, 3, 4000).is_empty());
        assert!(window.clip(23, 77, 4000).is_empty());
        assert_eq!(window.clip(23, 2, 4000), vec![2.0; 8000]);
        let mix = window.clip(23, 3, 4000);
        assert!(mix.contains(&1.) && mix.contains(&3.));
        assert!(mix.iter().all(|&v| v == 0. || v == 1. || v == 3.));
        assert_eq!(window.clip(23, 5, 4000), vec![5.0; 8000]);
    }

    #[test]
    fn expires_even_in_silence_and_never_repeats_a_whole_meeting() {
        let mut window = VoiceWindow::new(23);
        for id in 0..30 {
            let mut turn = line(id, "a", id * 4000);
            turn.end_ms = turn.start_ms + 4000;
            window.remember(&turn, &vec![1.; 64000], turn.end_ms);
        }
        assert!(window.clip(23, 0, 120000).is_empty());
        let slice = window.clip(23, 23, 120000);
        assert!(!slice.is_empty() && slice.len() <= 15 * 16000);
        assert!(window.samples <= 60 * 16000 * 2);
        window.purge(180001);
        assert_eq!(window.samples, 0);
        assert!(window.clip(23, 29, 180001).is_empty());
    }

    #[test]
    fn missing_whisper_does_not_trigger_other_recognizers() {
        let mut session = None;
        assert!(transcribe_again(
            &mut session,
            std::path::Path::new("missing-whisper.bin"),
            &vec![0.4; 16000],
            &transcribe_cpp::CancelToken::new(),
        )
        .is_empty());
        assert!(session.is_none());
    }

    #[test]
    fn closing_the_meeting_discards_all_audio_including_late_results() {
        let state = AudioRecheck::new(23);
        state.remember(&line(1, "a", 0), &[0.2; 8000]);
        state.close();
        state.remember(&line(2, "a", 10), &[0.4; 8000]);
        assert_eq!(state.window.lock().unwrap().samples, 0);
        assert!(state.gate.is_closed());
        assert!(state.cancel.is_cancelled());
    }

    #[tokio::test]
    #[ignore = "requires Whisper Small and a synthetic 16 kHz mono WAV spelling CAPP"]
    async fn synthetic_whisper_smoke() {
        let path = std::path::PathBuf::from(std::env::var_os("HANDY_TEST_RECHECK_MODEL").unwrap());
        let pcm = crate::audio_toolkit::read_wav_samples(
            std::env::var_os("HANDY_TEST_RECHECK_WAV").unwrap(),
        )
        .unwrap();
        let state = Arc::new(AudioRecheck::new(23));
        state.remember(&line(1, "a", 0), &pcm);
        assert!(state
            .clone()
            .recognize(27, 1, path.clone())
            .await
            .is_empty());
        let text = state.clone().recognize(23, 1, path.clone()).await;
        assert_eq!(
            text.chars()
                .filter(char::is_ascii_alphabetic)
                .collect::<String>()
                .to_uppercase(),
            "CAPP"
        );
        state.close();
        assert!(state.recognize(23, 1, path).await.is_empty());
    }
}

#[cfg(test)]
mod audio_consent_tests {
    use super::*;
    #[test]
    fn separate_opt_in_is_required_for_every_meeting_and_only_manual_requests() {
        let session = AudioRecheck::new(9);
        assert!(!session.may_upload(true, true, true));
        session.set_upload(true);
        assert!(session.may_upload(true, true, true));
        assert!(!session.may_upload(false, true, true));
        assert!(!session.may_upload(true, false, true));
        assert!(!session.may_upload(true, true, false));
        assert!(!AudioRecheck::new(10).may_upload(true, true, true));
        session.close();
        assert!(!session.may_upload(true, true, true));
    }
    #[test]
    fn wav_is_bounded_and_request_contains_only_one_file_and_short_prompt() {
        assert!(upload_body(&[], "abc").is_none());
        assert!(upload_body(&vec![0.0; MAX_CLIP + 1], "abc").is_none());
        let bytes = upload_body(&[0.5; 1600], &"a".repeat(900)).unwrap();
        let s = String::from_utf8_lossy(&bytes);
        assert_eq!(s.matches("RIFF").count(), 1);
        assert!(s.contains("WAVE"));
        assert!(s.contains(&"a".repeat(320)));
        assert!(!s.contains(&"a".repeat(321)));
        assert!(upload_body(&[0.3; 1600], BOUNDARY).is_none());
    }
}

const BOUNDARY: &str = "HandyMeetAudioPart810ef07dc8a64ad7";
fn upload_body(clip: &[f32], context: &str) -> Option<Vec<u8>> {
    if clip.is_empty() || clip.len() > MAX_CLIP {
        return None;
    }
    let prompt: String = context.chars().take(320).collect();
    let mut wav = std::io::Cursor::new(Vec::new());
    {
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: RATE as u32,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::new(&mut wav, spec).ok()?;
        for &sample in clip {
            writer
                .write_sample((sample.clamp(-1., 1.) * 32767.) as i16)
                .ok()?;
        }
        writer.finalize().ok()?;
    }
    let wav = wav.into_inner();
    if prompt.contains(BOUNDARY)
        || wav
            .windows(BOUNDARY.len())
            .any(|w| w == BOUNDARY.as_bytes())
    {
        return None;
    }
    let mut body = Vec::new();
    for (field, value) in [
        ("model", "gpt-4o-mini-transcribe"),
        ("prompt", prompt.as_str()),
    ] {
        if !value.is_empty() {
            body.extend_from_slice(format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"{field}\"\r\n\r\n{value}\r\n").as_bytes());
        }
    }
    body.extend_from_slice(format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.wav\"\r\nContent-Type: audio/wav\r\n\r\n").as_bytes());
    body.extend(wav);
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    Some(body)
}
pub(crate) fn audio_key() -> Option<String> {
    std::env::var("HANDYMEET_AUDIO_API_KEY")
        .ok()
        .filter(|s| !s.trim().is_empty())
}
impl AudioRecheck {
    pub(crate) fn set_upload(&self, value: bool) {
        self.upload
            .store(value, std::sync::atomic::Ordering::Release)
    }
    pub(crate) fn upload_enabled(&self) -> bool {
        self.upload.load(std::sync::atomic::Ordering::Acquire)
    }
    fn may_upload(&self, manual: bool, cloud: bool, has_key: bool) -> bool {
        manual && cloud && has_key && self.upload_enabled() && !self.gate.is_closed()
    }
    pub(crate) async fn remote_reading(
        &self,
        meeting_id: i64,
        utterance_id: i64,
        manual: bool,
        context: &str,
    ) -> Option<String> {
        let key = audio_key()?;
        let allowed = || {
            self.may_upload(
                manual,
                crate::provider::cloud_enabled(meeting_id, false),
                true,
            )
        };
        if !allowed() {
            return None;
        }
        let clip = self
            .window
            .lock()
            .ok()?
            .clip(meeting_id, utterance_id, self.now());
        let body = upload_body(&clip, context)?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(8))
            .build()
            .ok()?;
        if !allowed() {
            return None;
        }
        let response = client
            .post("https://api.openai.com/v1/audio/transcriptions")
            .bearer_auth(key)
            .header(
                "Content-Type",
                format!("multipart/form-data; boundary={BOUNDARY}"),
            )
            .body(body)
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?;
        let data = response.json::<serde_json::Value>().await.ok()?;
        let text = data["text"].as_str()?.trim();
        (allowed() && !text.is_empty()).then(|| text.chars().take(420).collect())
    }
}
