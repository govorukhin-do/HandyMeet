//! Optional local check for words split by the hard audio limit. The original
//! transcript stays authoritative. Only the copy used for notes is adjusted.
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
        let joined = stitch("Мы обсудим токени.", "Зацию в среду.", "Мы обсудим токенизацию в среду.");
        assert_eq!(joined, Some(("Мы обсудим токенизацию".into(), "в среду.".into())));
        assert!(stitch("Мы обсудим токени.", "Зацию в среду.", "Мы обсудим токенизацию в пятницу.").is_none());
        assert!(stitch("Им нужна до", "Ставка 7%", "Им нужна доставка 9%").is_none());
        assert!(stitch("Как за", "Брать?", "Как за брать?").is_none());
        assert!(stitch("Цена 1", "200 рублей", "Цена 1200 рублей").is_none());
        assert!(stitch("Можно за", "Брать?", "").is_none());
    }

    #[test]
    fn no_changes_to_middle_of_words_or_punctuation_away_from_the_seam() {
        assert_eq!(stitch("Есть API, нужен микросер", "Вис для отчётов.", "Есть API, нужен микросервис для отчётов."),
            Some(("Есть API, нужен микросервис".into(),"для отчётов.".into())));
        assert!(stitch("Есть API, нужен микросер", "Вис для отчётов.", "Есть API, нужен микросервис для отчетов.").is_none());
    }

    fn line(id: i64, text: &str) -> MeetingUtterance {
        MeetingUtterance {
            id,
            meeting_id: 1,
            speaker_id: "s".into(),
            speaker_name: "Test".into(),
            source: AudioSource::System,
            start_ms: (id-1)*6000,
            end_ms: id*6000,
            text: text.into(),
        }
    }

    #[test]
    fn only_the_same_channel_is_joined_and_originals_survive() {
        let mut review = Review::default();
        let a = line(1, "Новый микросер");
        let b = line(2, "Вис готов.");
        let mic = MeetingUtterance { source:AudioSource::Microphone, ..line(3, "Голос") };
        review.observe(&a, &[0.1], false, true, |_| unreachable!());
        review.observe(&mic, &[0.25], true, false, |_| unreachable!());
        review.observe(&b, &[0.2], true, false, |joined| {
            assert_eq!(joined, vec![0.1,0.2]);
            Some("Новый микросервис готов.".into())
        });
        let notes=review.into_notes();
        assert_eq!(notes[&1], "Новый микросервис");
        assert_eq!(notes[&2], "готов.");
        assert_eq!(a.text, "Новый микросер");
        assert_eq!(b.text, "Вис готов.");
    }

    #[test]
    fn pause_speaker_switch_error_and_missing_audio_do_not_change_notes() {
        for (follows_cut, row) in [
            (false, line(2,"Вис готов.")),
            (true, MeetingUtterance { speaker_id:"different".into(), ..line(2, "Вис готов.")}),
            (true, line(3,"Вис готов.")),
        ] {
            let mut review = Review::default();
            review.observe(&line(1,"Новый микросер"), &[0.1],false,true, |_| unreachable!());
            review.observe(&row, &[0.2],follows_cut,false, |_| unreachable!());
            assert!(review.into_notes().is_empty());
        }
        let mut review = Review::default();
        review.observe(&line(1,"Новый микросер"), &[0.1],false,true, |_| unreachable!());
        review.observe(&line(2,"Вис готов."), &[0.2],true,false, |_| None);
        assert!(review.into_notes().is_empty());
    }
    #[test]
    fn avoid_a_second_decoding_for_numbers_and_sentence_ends() {
        for (a,b) in [
            ("Сверим 100","200 рублей"),
            ("Уже готово?", "Можно проверять."),
            ("Они договорились про", "Отчёт."),
        ] {
            let mut review=Review::default();
            review.observe(&line(1,a), &[0.2], false, true, |_| unreachable!());
            review.observe(&line(2,b), &[0.2], true, false, |_| panic!("no possible join"));
            assert!(review.into_notes().is_empty());
        }
    }
}
