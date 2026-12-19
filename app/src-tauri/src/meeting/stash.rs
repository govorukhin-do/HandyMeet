use super::{notes, types::MeetingRecord};

pub fn markdown_for(meeting: &MeetingRecord) -> String {
    notes::to_markdown(
        &meeting.title,
        &meeting.your_name,
        meeting.started_at,
        &meeting.utterances,
        &meeting.notes,
        &meeting
            .speakers
            .iter()
            .map(|s| s.display_name.clone())
            .collect::<Vec<_>>(),
    )
}
