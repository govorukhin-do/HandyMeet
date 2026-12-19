import { useState, useEffect, useRef, useId } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  Cloud,
  HardDrive,
  ChevronDown,
  LoaderCircle,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { flow } from "../../flows";
import { usePending } from "../../flows/usePending";
import "./mode-picker.css";

const key = "handymeet.assistant";
export function readCodexPreference() {
  return localStorage.getItem(key) !== "local";
}

type Props = { meetingId?: number };
export function AssistantSelector({ meetingId }: Props) {
  return <Picker key={meetingId ?? "default"} meetingId={meetingId} />;
}

function Picker({ meetingId }: Props) {
  const ru = useTranslation().i18n.language.startsWith("ru");
  const live = meetingId !== undefined;
  const id = useId();
  const [cloud, setCloud] = useState<boolean | null>(() =>
    live ? null : readCodexPreference(),
  );
  const [busy, setBusy] = useState(live);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [retry, setRetry] = useState(0);
  const toggle = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const loading = usePending(busy);
  useEffect(() => {
    if (meetingId === undefined) return;
    let active = true;
    invoke<boolean>("meeting_get_assistant", { meetingId })
      .then((value) => {
        if (active) setCloud(value);
      })
      .catch((e) => {
        if (active) setError(String(e));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [meetingId, retry]);

  useEffect(() => {
    if (open) group.current?.scrollIntoView?.({ block: "nearest" });
  }, [open, confirm]);
  function close() {
    setOpen(false);
    setConfirm(false);
    toggle.current?.focus({ preventScroll: true });
  }
  async function select(next: boolean) {
    if (busy) return;
    if (next === cloud) {
      close();
      return;
    }
    if (live && next && !confirm) {
      setConfirm(true);
      return;
    }
    setError("");
    setBusy(true);
    try {
      if (meetingId === undefined) {
        localStorage.setItem(key, next ? "subscription" : "local");
        setCloud(next);
      } else {
        const value = await flow.switchAssistant(meetingId, () =>
          invoke<boolean>("meeting_set_assistant", {
            meetingId,
            useCodex: next,
          }),
        );
        setCloud(value);
      }
      close();
    } catch (e) {
      setError(String(e));
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  }

  const Icon = cloud === false ? HardDrive : Cloud;
  return (
    <div
      className="hm-assistant"
      ref={group}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !group.current?.contains(event.relatedTarget)
        ) {
          setOpen(false);
          setConfirm(false);
        }
      }}
    >
      <button
        type="button"
        className="hm-assistant-toggle"
        ref={toggle}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-busy={busy}
        onClick={() => {
          if (cloud === null) {
            if (!busy) {
              setBusy(true);
              setError("");
              setRetry((n) => n + 1);
            }
          } else if (open) close();
          else setOpen(true);
        }}
      >
        {loading ? (
          <LoaderCircle
            size={19}
            className="hm-assistant-loading"
            aria-hidden
          />
        ) : (
          <Icon size={19} aria-hidden />
        )}
        <span>{ru ? "Помощник" : "Assistant"}</span>
        <strong>
          {cloud === null
            ? error
              ? ru
                ? "Повторить"
                : "Retry"
              : "…"
            : cloud
              ? ru
                ? "Codex Sol · подписка"
                : "Codex Sol · plan"
              : ru
                ? "Gemma · локально"
                : "Gemma · local"}
        </strong>
        <ChevronDown size={18} aria-hidden />
      </button>
      {open && (
        <div id={id} className="hm-assistant-options">
          {confirm ? (
            <>
              <strong>
                {ru ? "Перейти на Codex Sol?" : "Switch to Codex Sol?"}
              </strong>
              <p>
                {ru
                  ? "Codex получит новые реплики для подсказок и текст всей встречи для итогов, включая сказанное до переключения. Расходуется лимит ChatGPT."
                  : "Codex will receive new turns for hints and the entire transcript for notes, including earlier speech. This uses your ChatGPT allowance."}
              </p>
              <div className="hm-assistant-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirm(false)}
                >
                  {ru ? "Отмена" : "Cancel"}
                </button>
                <button
                  type="button"
                  className="hm-assistant-confirm"
                  disabled={busy}
                  onClick={() => select(true)}
                >
                  {ru ? "Разрешить и перейти" : "Allow and switch"}
                </button>
              </div>
            </>
          ) : (
            <>
              <strong>
                {live
                  ? ru
                    ? "Помощник этой встречи"
                    : "This meeting’s assistant"
                  : ru
                    ? "Помощник по умолчанию"
                    : "Default assistant"}
              </strong>
              {[true, false].map((next) => {
                const OptionIcon = next ? Cloud : HardDrive;
                return (
                  <button
                    type="button"
                    key={String(next)}
                    data-assistant={next ? "codex" : "local"}
                    disabled={busy}
                    aria-pressed={next === cloud}
                    onClick={() => select(next)}
                  >
                    <OptionIcon size={21} aria-hidden />
                    {next ? "Codex Sol" : "Gemma"}
                    <small>
                      {next
                        ? ru
                          ? "Подписка"
                          : "Subscription"
                        : ru
                          ? "На компьютере"
                          : "On device"}
                    </small>
                    <span className="hm-choice-dot" aria-hidden>
                      {next === cloud && <Check size={14} strokeWidth={3} />}
                    </span>
                  </button>
                );
              })}
              <p>
                {ru
                  ? "Codex получает текст и расходует лимит ChatGPT. Gemma обрабатывает текст на компьютере."
                  : "Codex receives text and uses your ChatGPT allowance. Gemma processes text locally."}
              </p>
              {live && (
                <p>
                  {ru
                    ? "Выбор действует до конца встречи. Уже отправленные запросы могут завершиться."
                    : "This choice lasts until the meeting ends. Submitted requests may still finish."}
                </p>
              )}
            </>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
