import { useEffect, useId, useReducer, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  Cloud,
  HardDrive,
  ChevronDown,
  LoaderCircle,
  Workflow,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { flow, useFlows } from "../../flows";
import { usePending } from "../../flows/usePending";
import {
  modes,
  meetingMode,
  rememberMode,
  defaultMode,
  preferenceKey,
  pickerTransition,
  type RecognitionMode,
  type PickerState,
} from "../../flows/recognition";
import "./mode-picker.css";

const icons = { hybrid: Workflow, cloud: Cloud, local: HardDrive };
export function AssistantSelector({ meetingId }: { meetingId?: number }) {
  return <Picker key={meetingId ?? "default"} meetingId={meetingId} />;
}
function Picker({ meetingId }: { meetingId?: number }) {
  const { familiar = [] } = useFlows();
  const ru = useTranslation().i18n.language.startsWith("ru");
  const labels = ru
    ? { hybrid: "Гибридный", cloud: "Облачный", local: "Полностью локальный" }
    : { hybrid: "Hybrid", cloud: "Cloud", local: "Fully local" };
  const routes = ru
    ? {
        hybrid: "Термины выделяются локально → объясняет Terra",
        cloud: "Terra выделяет и объясняет термины",
        local: "Термины выделяются локально → объясняет Gemma",
      }
    : {
        hybrid: "Local detection → Terra explains",
        cloud: "Terra finds and explains terms",
        local: "Local detection → Gemma explains",
      };
  const id = useId();
  const initial: PickerState =
    meetingId === undefined
      ? { tag: "closed", mode: defaultMode() }
      : { tag: "loading", mode: null };
  const [s, send] = useReducer(pickerTransition, initial);
  const toggle = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const busy = s.tag === "loading" || s.tag === "saving";
  const loading = usePending(busy);
  const open = s.tag === "open" || s.tag === "confirm" || s.tag === "saving";
  useEffect(() => {
    if (s.tag !== "loading" || meetingId === undefined) return;
    let active = true;
    void invoke<boolean>("meeting_get_assistant", { meetingId })
      .then((cloud) => {
        if (active)
          send({
            type: "ready",
            mode: !cloud
              ? "local"
              : meetingMode(meetingId) === "cloud"
                ? "cloud"
                : "hybrid",
          });
      })
      .catch((e) => {
        if (active) send({ type: "failure", message: String(e) });
      });
    return () => {
      active = false;
    };
  }, [meetingId, s.tag]);
  useEffect(() => {
    if (open) group.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  function close() {
    send({ type: "close" });
    toggle.current?.focus({ preventScroll: true });
  }
  async function commit(next: RecognitionMode) {
    try {
      if (meetingId === undefined) localStorage.setItem(preferenceKey, next);
      else
        await flow.switchAssistant(
          meetingId,
          async () => {
            const result = await invoke<boolean>("meeting_set_assistant", {
              meetingId,
              useCodex: next !== "local",
            });
            if (result !== (next !== "local"))
              throw Error(
                ru ? "Не удалось сменить режим" : "Could not switch modes",
              );
            rememberMode(meetingId, next);
            if (next !== "cloud")
              void invoke("detect_terms", { text: "" }).catch(flow.report);
            return result;
          },
          next,
        );
      send({ type: "ready", mode: next });
      toggle.current?.focus({ preventScroll: true });
    } catch (e) {
      send({ type: "failure", message: String(e) });
    }
  }
  function choose(mode: RecognitionMode) {
    const e = { type: "choose", mode } as const;
    const next = pickerTransition(s, e);
    send(e);
    if (next.tag === "saving") void commit(mode);
    if (next.tag === "closed") toggle.current?.focus({ preventScroll: true });
  }
  const Icon = icons[s.mode ?? "local"];
  return (
    <div
      className="hm-assistant"
      ref={group}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !group.current?.contains(e.relatedTarget))
          send({ type: "close" });
      }}
    >
      <button
        type="button"
        className="hm-assistant-toggle"
        ref={toggle}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-busy={busy}
        disabled={busy}
        onClick={() => {
          if (!s.mode) send({ type: "retry" });
          else if (open) close();
          else send({ type: "open" });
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
        <span>{ru ? "Термины" : "Terms"}</span>
        <strong>
          {s.mode
            ? labels[s.mode]
            : s.tag === "error"
              ? ru
                ? "Повторить"
                : "Retry"
              : "…"}
        </strong>
        <ChevronDown size={18} aria-hidden />
      </button>
      {open && (
        <div id={id} className="hm-assistant-options">
          {s.tag === "confirm" ? (
            <>
              <strong>
                {ru
                  ? "Разрешить обработку в Codex?"
                  : "Allow processing in Codex?"}
              </strong>
              <p>
                {s.next === "cloud"
                  ? ru
                    ? "Для подсказок Terra получит текст реплик."
                    : "Terra receives transcript text for hints."
                  : ru
                    ? "Для подсказок Terra получит названия терминов."
                    : "Terra receives terms for hints."}{" "}
                {ru
                  ? "Для примера Codex может получить выделенный текст, правила и навык проекта. Для итогов Sol получит текст всей встречи. Расходуется лимит ChatGPT."
                  : "Project examples share rules and skills with Codex. Sol receives the entire transcript for notes. Uses your ChatGPT plan."}
              </p>
              <div className="hm-assistant-actions">
                <button type="button" onClick={() => send({ type: "cancel" })}>
                  {ru ? "Отмена" : "Cancel"}
                </button>
                <button
                  type="button"
                  className="hm-assistant-confirm"
                  onClick={() => {
                    send({ type: "approve" });
                    void commit(s.next);
                  }}
                >
                  {ru ? "Разрешить и перейти" : "Allow and switch"}
                </button>
              </div>
            </>
          ) : (
            <>
              <strong>
                {meetingId === undefined
                  ? ru
                    ? "Режим по умолчанию"
                    : "Default mode"
                  : ru
                    ? "До конца встречи"
                    : "For this meeting"}
              </strong>
              {modes.map((mode) => {
                const I = icons[mode];
                return (
                  <button
                    type="button"
                    key={mode}
                    data-assistant={mode}
                    disabled={busy}
                    aria-pressed={mode === s.mode}
                    onClick={() => choose(mode)}
                  >
                    <I size={20} aria-hidden />
                    <span className="hm-assistant-route">
                      {labels[mode]}
                      <small>{routes[mode]}</small>
                    </span>
                    <span className="hm-choice-dot" aria-hidden>
                      {mode === s.mode && <Check size={14} strokeWidth={3} />}
                    </span>
                  </button>
                );
              })}
              <p>
                {ru
                  ? "Речь всегда распознаётся на компьютере. Итоги — Sol в облаке или Gemma локально."
                  : "Speech stays on device. Notes use Sol in the cloud or Gemma locally."}
              </p>
              {familiar.length > 0 && (
                <details className="hm-familiar">
                  <summary>
                    {ru ? "Уже знаю" : "Familiar terms"} · {familiar.length}
                  </summary>
                  {familiar.map((term) => (
                    <button
                      key={term}
                      type="button"
                      title={ru ? "Вернуть подсказки" : "Restore hints"}
                      onClick={() => {
                        try {
                          flow.forgetKnown(term);
                        } catch (e) {
                          send({ type: "failure", message: String(e) });
                        }
                      }}
                    >
                      {term} ×
                    </button>
                  ))}
                </details>
              )}
            </>
          )}
        </div>
      )}
      {s.tag === "error" && <p role="alert">{s.message}</p>}
    </div>
  );
}
