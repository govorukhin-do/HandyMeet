import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { usePending } from "../../flows/usePending";

export function SummaryFocus({ meetingId }: { meetingId: number }) {
  const ru = useTranslation().i18n.language.startsWith("ru");
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(true);
  const [retry, setRetry] = useState(0);
  const loading = usePending(pending);
  useEffect(() => {
    let alive = true;
    invoke<string>("meeting_get_summary_focus", { meetingId })
      .then((text) => {
        if (alive) {
          setSaved(text);
          setDraft(text);
        }
      })
      .catch((e) => {
        if (alive) setError(String(e));
      })
      .finally(() => {
        if (alive) setPending(false);
      });
    return () => {
      alive = false;
    };
  }, [meetingId, retry]);
  async function save() {
    if (pending) return;
    setError("");
    setPending(true);
    if (saved === null) {
      setRetry((n) => n + 1);
      return;
    }
    try {
      const focus = draft.trim();
      await invoke("meeting_set_summary_focus", { meetingId, focus });
      setSaved(focus);
      setDraft(focus);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="hm-summary-preference space-y-3">
      <label>
        <strong>
          {ru ? "Что ещё разобрать в этой встрече?" : "What else should we cover for this meeting?"}
        </strong>
        <textarea
          data-summary-focus
          rows={3}
          maxLength={1600}
          disabled={pending || saved === null}
          value={draft}
          placeholder={
            ru
              ? "Например, какие возражения клиента остались без ответа?"
              : "For example, which customer objections went unanswered?"
          }
          onChange={(e) => {
            setDraft(e.currentTarget.value);
          }}
        />
      </label>
      {error && (
        <p role="alert" className="hm-error">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-save-summary
          className="hm-chip"
          disabled={pending || draft === saved}
          onClick={() => void save()}
        >
          {saved === null && error
            ? ru
              ? "Повторить"
              : "Retry"
            : ru
              ? "Сохранить"
              : "Save"}
        </button>
        <span role="status" className="text-sm text-ink-2">
          {loading
            ? ru
              ? "Подождите…"
              : "Working…"
            : saved !== null && saved === draft && saved
              ? ru
                ? "Сохранено"
                : "Saved"
              : ""}
        </span>
      </div>
    </section>
  );
}
