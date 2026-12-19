use super::control::{CaptureAction, Controls, DictationGate};
use super::types::AudioSource;
use anyhow::{anyhow, Result};
use handy_recorder::{AudioChunk, Channels, InputDevice, Recorder, RecorderConfig, Sink};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc::Sender, Arc};
use std::thread::JoinHandle;

// Classify pause and mute at capture time. A queued frame from a paused
// period must stay private even if the session worker has already resumed.
#[derive(Clone)]
pub struct FrameSender {
    output: Sender<(AudioSource, Vec<f32>)>,
    controls: Arc<Controls>,
    generations: Arc<[AtomicU64; 2]>,
}

impl FrameSender {
    pub fn new(output: Sender<(AudioSource, Vec<f32>)>, controls: Arc<Controls>) -> Self {
        Self { output, controls, generations: Arc::default() }
    }

    fn send(&self, source: AudioSource, audio: &[f32]) {
        let mic = source == AudioSource::Microphone;
        let frame = match self.controls.capture_action(mic, &self.generations[mic as usize]) {
            CaptureAction::Audio => audio.to_vec(),
            CaptureAction::Boundary => Vec::new(),
            CaptureAction::Discard => return,
        };
        let _ = self.output.send((source, frame));
    }
}

struct SourceSink {
    source: AudioSource,
    tx: FrameSender,
    dictation: Arc<DictationGate>,
    previous: u64,
}

impl SourceSink {
    fn new(source: AudioSource, tx: FrameSender, dictation: Arc<DictationGate>) -> Self {
        let previous = dictation.snapshot();
        Self { source, tx, dictation, previous }
    }
}

impl Sink for SourceSink {
    fn process_chunk(&mut self, chunk: AudioChunk<'_>) {
        if chunk.valid_frames == 0 { return; }
        if self.source == AudioSource::Microphone {
            let current = self.dictation.snapshot();
            if current != self.previous {
                self.previous = current;
                // A block straddling a press or release may contain private
                // speech. Queue only a turn boundary, never the mixed samples.
                self.tx.send(self.source, &[]);
                return;
            }
            if DictationGate::reserved(current) { return; }
        }
        self.tx.send(self.source, &chunk.samples[..chunk.valid_frames]);
    }
}

pub struct CaptureHandle {
    stop: Arc<AtomicBool>,
    inputs: Vec<Recorder<SourceSink>>,
    loopback: Option<JoinHandle<()>>,
}

impl CaptureHandle {
    pub fn stop(self) {
        drop(self);
    }
}

impl Drop for CaptureHandle {
    fn drop(&mut self) {
        // A failure opening the second device or launching the worker must also
        // release the first device, including its copy of the queue sender.
        self.stop.store(true, Ordering::Release);
        for input in self.inputs.drain(..) {
            let _ = input.stop();
        }
        if let Some(handle) = self.loopback.take() {

            handle.thread().unpark();
            // Never hang the main window on a broken device driver.
            let limit = std::time::Instant::now()+std::time::Duration::from_millis(350);
            while !handle.is_finished() && std::time::Instant::now()<limit {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            if handle.is_finished() {let _ = handle.join();}
        }
    }
}

fn open_input(name: Option<&str>, selected_channel: Option<u16>, source: AudioSource, tx: FrameSender, dictation: Arc<DictationGate>)
    -> Result<Recorder<SourceSink>> {
    let device = match name {
        Some(name) => {
            let found = handy_recorder::list_input_devices()?.into_iter().find(|d| d.name == name);
            // Never silently substitute the microphone for a missing loopback.
            if found.is_none() && source == AudioSource::System {
                return Err(anyhow!("Audio input {name} is unavailable"));
            }
            found.map(|d| d.id)
        }
        None => None,
    };
    let recorder = Recorder::open(RecorderConfig {
        device,
        channels: selected_channel.map_or(Channels::MixToMono, Channels::Only),
        frames_per_chunk: Some(480),
        ..RecorderConfig::speech()
    })?;
    recorder.start(SourceSink::new(source, tx, dictation)).map_err(|e| anyhow!("Meeting input: {}", e.error))?;
    Ok(recorder)
}

pub fn start_dual_capture(
    microphone_name: Option<String>,
    selected_channel: Option<u16>,
    system_audio_device: Option<String>,
    dictation: Arc<DictationGate>,
    tx: FrameSender,
) -> Result<CaptureHandle> {
    let mut handle = CaptureHandle {
        stop: Arc::new(AtomicBool::new(false)),
        inputs: vec![open_input(microphone_name.as_deref(), selected_channel, AudioSource::Microphone, tx.clone(), dictation.clone())?],
        loopback: None,
    };
    if let Some(name) = system_audio_device.filter(|n| n != "auto" && !n.is_empty()) {
        handle.inputs.push(open_input(Some(&name), None, AudioSource::System, tx, dictation)?);
    } else {
        #[cfg(windows)]
        {
            handle.loopback = Some(windows_loopback::start(tx, Arc::clone(&handle.stop))?);
        }
        #[cfg(not(windows))]
        {
            let input = list_system_audio_candidates()?.into_iter().next()
                .ok_or_else(|| anyhow!("No loopback input. Select a monitor audio source."))?;
            handle.inputs.push(open_input(Some(&input.name), None, AudioSource::System, tx, dictation)?);
        }
    }
    Ok(handle)
}

pub fn list_system_audio_candidates() -> Result<Vec<InputDevice>> {
    let mut devices = handy_recorder::list_input_devices()?;
    devices.retain(|device| looks_like_loopback_device(&device.name));
    Ok(devices)
}

fn looks_like_loopback_device(name: &str) -> bool {
    let name = name.to_lowercase();
    const KEYWORDS: &[&str] = &[
        "blackhole",
        "monitor of",
        ".monitor",
        "loopback",
        "soundflower",
        "vb-audio",
        "vb cable",
        "cable output",
        "stereo mix",
        "what u hear",
        "wave out mix",
        "system audio",
        "aggregate",
    ];
    KEYWORDS.iter().any(|keyword| name.contains(keyword))
}

#[cfg(windows)]
mod windows_loopback {
    use super::*;
    use crate::audio_toolkit::audio::MeetingFrames;
    use crate::meeting::types::AudioSource;
    use anyhow::{anyhow, Result};
    use log::{info, warn};
    use std::ptr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IAudioCaptureClient, IAudioClient, IMMDevice, IMMDeviceEnumerator,
        AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK,
        MMDeviceEnumerator, WAVEFORMATEX, WAVEFORMATEXTENSIBLE, WAVE_FORMAT_PCM,
    };
    use windows::Win32::Media::Multimedia::{KSDATAFORMAT_SUBTYPE_IEEE_FLOAT, WAVE_FORMAT_IEEE_FLOAT};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    const CHECK: Duration = Duration::from_millis(500);
    const RETRY: Duration = Duration::from_millis(250);
    const PCM: windows::core::GUID = windows::core::GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);

    pub fn start(tx: FrameSender, stop: Arc<AtomicBool>) -> Result<JoinHandle<()>> {
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        let running = stop.clone();
        let handle = thread::Builder::new()
            .name("meeting-wasapi-loopback".into())
            .spawn(move || {
                let mut ready = Some(ready_tx);
                let mut warned = false;
                while !running.load(Ordering::Acquire) {
                    // One device at a time. Drop all COM interfaces before opening
                    // a replacement, even when the sound service itself restarted.
                    let result = run(&tx, &running, &mut ready);
                    if running.load(Ordering::Acquire) { break; }
                    if let Err(err) = result {
                        if let Some(startup) = ready.take() {
                            let _ = startup.send(Err(err.to_string()));
                            break;
                        }
                        if !warned { warn!("WASAPI disconnected, retrying: {err:#}"); }
                        warned = true;
                        if !wait_for_retry(&running, RETRY) {break;}
                    } else {
                        warned = false;
                    }
                }
            })?;
        match ready_rx.recv_timeout(Duration::from_secs(4)) {
            Ok(Ok(())) => Ok(handle),
            status => {
                stop.store(true, Ordering::Release);
                handle.thread().unpark();
                match status {
                    Ok(Err(error)) => Err(anyhow!(error)),
                    _ => Err(anyhow!("WASAPI loopback did not start in time")),
                }
            }
        }
    }

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) { unsafe { CoUninitialize() } }
    }

    fn default_output(enumerator: &IMMDeviceEnumerator) -> Result<(IMMDevice, String)> {
        unsafe {
            let device = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
            let ptr = device.GetId()?;
            let id = ptr.to_string();
            CoTaskMemFree(Some(ptr.0.cast()));
            Ok((device, id?))
        }
    }

    fn run(tx: &FrameSender, stop: &AtomicBool,
           ready: &mut Option<mpsc::SyncSender<Result<(), String>>>) -> Result<()> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            let _apartment = Apartment;
            let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let (device, id) = default_output(&enumerator)?;
            let audio: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
            let ptr = audio.GetMixFormat()?;
            if ptr.is_null() { return Err(anyhow!("WASAPI mix format was null")); }
            let format = *ptr;
            let layout = encoding(ptr);
            let initialized = audio.Initialize(
                AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 1_000_000, 0, ptr, None);
            CoTaskMemFree(Some(ptr.cast()));
            initialized?;
            let layout = layout?;
            let channels = format.nChannels as usize;
            let stride = format.nBlockAlign as usize;
            if channels == 0 || stride != channels * layout.width() {
                return Err(anyhow!("Inconsistent WASAPI channel layout"));
            }
            let mut frames = MeetingFrames::new(format.nSamplesPerSec)?;
            let capture: IAudioCaptureClient = audio.GetService()?;
            if stop.load(Ordering::Acquire) {return Ok(());}
            audio.Start()?;
            if let Some(startup) = ready.take() { let _ = startup.send(Ok(())); }
            info!("WASAPI connected ({channels} channels, {layout:?})");
            let emit = |frame: &[f32]| tx.send(AudioSource::System, frame);
            let result = (|| -> Result<()> {
                let mut last_check = Instant::now();
                while !stop.load(Ordering::Acquire) {
                    if last_check.elapsed() >= CHECK {
                        let current = default_output(&enumerator).ok().map(|(_,id)|id);
                        if should_reopen(&id,current.as_deref(),false) {break;}
                        last_check = Instant::now();
                    }
                    let packet = capture.GetNextPacketSize();
                    if should_reopen(&id,Some(&id),packet.is_err()) {
                        return Err(anyhow!("WASAPI device invalidated"));
                    }
                    if packet? == 0 {
                        thread::park_timeout(Duration::from_millis(10));
                        continue;
                    }
                    let mut data = ptr::null_mut();
                    let mut count = 0;
                    let mut flags = 0;
                    capture.GetBuffer(&mut data, &mut count, &mut flags, None, None)?;
                    if count == 0 {continue;}
                    let mono = if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                        vec![0.;count as usize]
                    } else {
                        decode_frames(std::slice::from_raw_parts(data, count as usize * stride),channels,layout)
                    };
                    let release = capture.ReleaseBuffer(count);
                    frames.push(&mono,emit)?;
                    release?;
                }
                Ok(())
            })();
            // Flush the pending partial frame on both switches and device failure.
            frames.finish(emit)?;
            let _ = audio.Stop();
            result
        }
    }

    unsafe fn encoding(ptr: *const WAVEFORMATEX) -> Result<Encoding> {
        let format = *ptr;
        let tag_value = format.wFormatTag;
        let kind = match tag_value {
            0xfffe if format.cbSize >= 22 => (*ptr.cast::<WAVEFORMATEXTENSIBLE>()).SubFormat,
            tag if tag == WAVE_FORMAT_PCM as u16 => PCM,
            tag if tag == WAVE_FORMAT_IEEE_FLOAT as u16 => KSDATAFORMAT_SUBTYPE_IEEE_FLOAT,
            _ => return Err(anyhow!("Unsupported WASAPI audio format")),
        };
        let bits = format.wBitsPerSample;
        match (kind, bits) {
            (k,32) if k==KSDATAFORMAT_SUBTYPE_IEEE_FLOAT => Ok(Encoding::Float),
            (k,16) if k==PCM => Ok(Encoding::Pcm16),
            (k,24) if k==PCM => Ok(Encoding::Pcm24),
            (k,32) if k==PCM => Ok(Encoding::Pcm32),
            _ => Err(anyhow!("Unsupported WASAPI sample width {bits}")),
        }
    }
}

// Endpoint policy
#[cfg(any(windows,test))]
fn should_reopen(active:&str,current: Option<&str>,invalidated:bool)->bool {
    invalidated || current!=Some(active)
}

#[cfg(any(windows,test))]
fn wait_for_retry(stop:&std::sync::atomic::AtomicBool,delay:std::time::Duration)->bool {
    let start=std::time::Instant::now();
    while !stop.load(std::sync::atomic::Ordering::Acquire) {
        if start.elapsed()>=delay {return true;}
        std::thread::park_timeout(delay.saturating_sub(start.elapsed()));
    }
    false
}

#[cfg(any(windows,test))]
#[derive(Clone,Copy,Debug)]
enum Encoding { Float, Pcm16, Pcm24, Pcm32 }
#[cfg(any(windows,test))]
impl Encoding {
    fn width(self) -> usize {match self {Self::Pcm16=>2,Self::Pcm24=>3,_=>4}}
}

#[cfg(any(windows,test))]
fn decode_frames(bytes:&[u8],channels:usize,encoding:Encoding)->Vec<f32>{
    let width=encoding.width();
    bytes.chunks_exact(width*channels).map(|frame|{
        frame.chunks_exact(width).map(|b|match encoding{
            Encoding::Float=>f32::from_le_bytes([b[0],b[1],b[2],b[3]]),
            Encoding::Pcm16=>i16::from_le_bytes([b[0],b[1]]) as f32/32768.,
            Encoding::Pcm24=>i32::from_le_bytes([0,b[0],b[1],b[2]]) as f32/2147483648.,
            Encoding::Pcm32=>i32::from_le_bytes([b[0],b[1],b[2],b[3]]) as f32/2147483648.,
        }).sum::<f32>()/channels as f32
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    #[test]
    fn delayed_queue_keeps_system_audio_but_excludes_dictation_and_its_tail() {
        let (tx, rx) = std::sync::mpsc::channel();
        let tx = FrameSender::new(tx, Arc::default());
        let gate = Arc::new(DictationGate::default());
        let mut mic = SourceSink::new(AudioSource::Microphone, tx.clone(), gate.clone());
        let mut system = SourceSink::new(AudioSource::System, tx, gate.clone());

        let send = |sink: &mut SourceSink, value: f32| {
            sink.process_chunk(AudioChunk {
                samples: &[value; 480], valid_frames: 480, sample_rate: 16_000, channels: 1,
            });
        };
        send(&mut mic, 1.);
        let reservation = gate.reserve();
        send(&mut mic, 2.);
        send(&mut system, 3.);
        send(&mut mic, 4.);
        drop(reservation);
        send(&mut mic, 5.); // partial block, captured across release
        send(&mut mic, 6.);

        // The worker is behind. By the time it reads, the key has been released.
        let delivered = rx.try_iter()
            .filter_map(|(source, frame)| frame.first().map(|v| (source, *v)))
            .collect::<Vec<_>>();
        assert_eq!(delivered, vec![
            (AudioSource::Microphone, 1.),
            (AudioSource::System, 3.),
            (AudioSource::Microphone, 6.),
        ]);
    }
    #[test]
    fn a_delayed_consumer_never_receives_muted_or_paused_samples() {
        let (tx, rx) = std::sync::mpsc::channel();
        let controls = Arc::new(Controls::default());
        let tx = FrameSender::new(tx, controls.clone());
        let send = |sample| {
            tx.send(AudioSource::Microphone, &[sample]);
            tx.send(AudioSource::System, &[sample]);
        };
        send(1.);
        controls.set(false, true);
        send(2.);
        send(3.);
        controls.set(true, false);
        send(4.);
        send(5.);
        controls.set(false, false);
        send(6.);
        send(7.);
        let kept: Vec<_> = rx.try_iter().filter_map(|(s, f)| f.first().map(|v| (s, *v))).collect();
        use AudioSource::{Microphone as M, System as S};
        assert_eq!(kept, vec![(M, 1.), (S, 1.), (S, 2.), (S, 3.), (M, 7.), (S, 7.)]);
    }
    #[test]
    fn follows_default_device_or_recovers_without_restarting_the_meeting() {
        assert!(!should_reopen("headset", Some("headset"), false));
        assert!(should_reopen("headset", Some("speakers"), false));
        assert!(should_reopen("headset", None, false));
        assert!(should_reopen("headset", Some("headset"), true));
    }
    #[test]
    fn stop_aborts_retry_without_waiting_for_audio() {
        let stop = std::sync::atomic::AtomicBool::new(true);
        assert!(!wait_for_retry(&stop, Duration::from_millis(1)));
    }
    #[test]
    fn packed_24_bit_pcm_preserves_channel_count_sign_and_tail() {
        let data = [0u8, 0, 64, 0, 0, 64, 0, 0, 128, 0, 0, 0];
        assert_eq!(decode_frames(&data, 2, Encoding::Pcm24), vec![0.5, -0.5]);
    }
    #[test]
    fn pcm_and_float_do_not_assume_alignment_or_extend_truncated_packets() {
        let data = [1u8, 0, 64, 0, 192, 42];
        assert_eq!(decode_frames(&data[1..], 1, Encoding::Pcm16), vec![0.5,-0.5]);
        assert_eq!(decode_frames(&(-0.5f32).to_le_bytes(), 1, Encoding::Float), vec![-0.5]);
        assert_eq!(decode_frames(&i32::MIN.to_le_bytes(), 1, Encoding::Pcm32), vec![-1.0]);
    }
}