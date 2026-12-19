use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

/// Shared between Handy's dictation and the meeting microphone sink. The low
/// word counts reservations, including startup and cancellation. The high word
/// changes on each start, even if a whole dictation fits between callbacks.
#[derive(Default, Debug)]
pub struct DictationGate(AtomicU64);

#[derive(Debug)]
pub struct MicReservation {
    gate: Arc<DictationGate>,
}

impl DictationGate {
    pub fn reserve(self: &Arc<Self>) -> Arc<MicReservation> {
        self.0.fetch_add((1 << 32) + 1, Ordering::AcqRel);
        Arc::new(MicReservation { gate: Arc::clone(self) })
    }

    pub fn snapshot(&self) -> u64 {
        self.0.load(Ordering::Acquire)
    }

    pub fn reserved(snapshot: u64) -> bool {
        snapshot as u32 != 0
    }
}

impl Drop for MicReservation {
    fn drop(&mut self) {
        self.gate.0.fetch_sub(1, Ordering::AcqRel);
    }
}


/// One atomic snapshot prevents an intermediate unmute between control changes.
#[derive(Default)]
pub struct Controls(AtomicU64);

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum CaptureAction {
    Audio,
    Boundary,
    Discard,
}

impl Controls {
    // Each half is a generation counter. Its low bit is the current flag.
    // A very short pause can start and end before the next audio callback.
    pub(crate) fn capture_action(&self, mic: bool, last: &AtomicU64) -> CaptureAction {
        let mask = if mic { u64::MAX } else { u32::MAX as u64 };
        let stamp = self.0.load(Ordering::Acquire) & mask;
        if last.swap(stamp, Ordering::AcqRel) != stamp {
            CaptureAction::Boundary
        } else if stamp & ((1_u64 << 32) | 1) != 0 {
            CaptureAction::Discard
        } else {
            CaptureAction::Audio
        }
    }

    pub fn set(&self, paused: bool, muted: bool) {
        let advance = |n: u32, flag: bool| n.wrapping_add((n & 1) ^ u32::from(flag));
        let mut old = self.0.load(Ordering::Acquire);
        loop {
            let pause_epoch = advance(old as u32, paused);
            let mute_epoch = advance((old >> 32) as u32, muted);
            let next = u64::from(pause_epoch) | (u64::from(mute_epoch) << 32);
            match self.0.compare_exchange_weak(old, next, Ordering::AcqRel, Ordering::Acquire) {
                Ok(_) => break,
                Err(actual) => old = actual,
            }
        }
    }

    pub fn snapshot(&self) -> (bool, bool) {
        let bits = self.0.load(Ordering::Acquire);
        (bits & 1 != 0, (bits >> 32) & 1 != 0)
    }

    pub fn accepts(&self, microphone: bool, dictating: bool) -> bool {
        let (paused, muted) = self.snapshot();
        !paused && !(microphone && (muted || dictating))
    }
}
pub(crate) fn require_active(active: Option<i64>, requested: i64) -> Result<(), String> {
    if requested <= 0 || active != Some(requested) {
        return Err("Эта встреча уже не записывается.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switching_assistant_requires_the_same_active_meeting() {
        assert!(require_active(Some(42), 42).is_ok());
        assert!(require_active(Some(42), 41).is_err());
        assert!(require_active(None, 42).is_err());
        assert!(require_active(Some(0), 0).is_err());
    }

    #[test]
    fn overlapping_starts_and_cancel_hold_the_mic_until_last_release() {
        let gate = Arc::new(DictationGate::default());
        let before = gate.snapshot();
        let first = gate.reserve();
        let stopping = Arc::clone(&first);
        drop(first);
        let retry = gate.reserve();
        drop(retry);
        assert!(DictationGate::reserved(gate.snapshot()));
        drop(stopping);
        assert!(!DictationGate::reserved(gate.snapshot()));
        assert_ne!(gate.snapshot(), before);
    }

    #[test]
    fn transitions_discard_mixed_input_even_when_an_entire_pause_fits_between_callbacks() {
        use CaptureAction::*;
        let mic=AtomicU64::new(0);
        let sys=AtomicU64::new(0);
        let controls=Controls::default();
        controls.set(true,false);
        controls.set(false,false);
        assert_eq!(controls.capture_action(false,&sys),Boundary);
        assert_eq!(controls.capture_action(true,&mic),Boundary);
        assert_eq!(controls.capture_action(false,&sys),Audio);
        assert_eq!(controls.capture_action(true,&mic),Audio);
        controls.set(false,true);
        assert_eq!(controls.capture_action(false,&sys),Audio);
        assert_eq!(controls.capture_action(true,&mic),Boundary);
        assert_eq!(controls.capture_action(true,&mic),Discard);
        controls.set(false,false);
        assert_eq!(controls.capture_action(true,&mic),Boundary);
        assert_eq!(controls.capture_action(true,&mic),Audio);
    }

    #[test]
    fn pause_mute_and_dictation_are_independent() {
        let state = Controls::default();
        assert!(state.accepts(true, false));
        assert!(!state.accepts(true, true));
        assert!(state.accepts(false, true));
        state.set(false, true);
        assert!(!state.accepts(true, false));
        assert!(state.accepts(false, false));
        state.set(true, false);
        assert!(!state.accepts(true, false));
        assert!(!state.accepts(false, false));
        state.set(false, false);
        assert!(state.accepts(true, false));
    }
}

