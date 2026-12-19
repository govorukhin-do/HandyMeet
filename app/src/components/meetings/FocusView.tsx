import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  Square,
  PanelsTopLeft,
  Lightbulb,
  Search,
  Check,
  Pin,
  PinOff,
  X,
} from "lucide-react";
import type { FlowResult, Line } from "../../flows/types.ts";
import type { MeetingRecord } from "@/bindings";
import { lookupTerm } from "../../flows/lookupTerms";
import { selectCards, type Cards } from "./focus";
import { usePending } from "../../flows/usePending";
import "./focus.css";

type Action = (action: "pin" | "dismiss", row: FlowResult) => void;

export function PinHint({
  pin,
  onClick,
}: {
  pin: boolean;
  onClick: () => void;
}) {
  const ru = useTranslation().i18n.language.startsWith("ru");
  const label = pin
    ? ru
      ? "Открепить подсказку"
      : "Unpin hint"
    : ru
      ? "Закрепить подсказку"
      : "Pin hint";
  return (
    <button
      type="button"
      className="hm-focus-pin"
      aria-label={label}
      title={label}
      aria-pressed={pin}
      onClick={onClick}
    >
      {pin ? <PinOff size={20} /> : <Pin size={20} />}
    </button>
  );
}

function HintCard({
  row,
  pinned,
  act,
  previous,
  next,
  counter,
}: {
  row: FlowResult;
  pinned: boolean;
  act: Action;
  previous?: () => void;
  next?: () => void;
  counter?: string;
}) {
  const ru = useTranslation().i18n.language.startsWith("ru");
  const close = ru ? "Убрать подсказку" : "Dismiss hint";
  const text = row.text.trim().replace(/\*\*([^*\n]+)\*\*/g, "$1");
  const parts =
    (row.isHint || row.scenarioId === "terms") &&
    text.match(/^([^.!?\n]{1,48}?)(?:\s+[—–]\s+|\n+)([\s\S]+)$/u);
  const title = parts ? parts[1].trim() : row.stepName;
  const body = parts ? parts[2].trim() : text;
  return (
    <article className="hm-focus-card" aria-label={title}>
      <div className="hm-focus-tools">
        <strong title={title}>{title}</strong>
        {counter && (
          <>
            <button
              aria-label={
                ru ? "Предыдущая закреплённая" : "Previous pinned hint"
              }
              onClick={previous}
            >
              <ChevronLeft size={20} />
            </button>
            <span className="hm-focus-count">{counter}</span>
            <button
              aria-label={ru ? "Следующая закреплённая" : "Next pinned hint"}
              onClick={next}
            >
              <ChevronRight size={20} />
            </button>
          </>
        )}
        <PinHint pin={pinned} onClick={() => act("pin", row)} />
        <button
          type="button"
          className="hm-focus-dismiss"
          aria-label={close}
          title={close}
          onClick={() => act("dismiss", row)}
        >
          <X size={24} />
        </button>
      </div>
      <p tabIndex={0} className="hm-focus-body">
        {body}
      </p>
    </article>
  );
}

type Props = {
  mode: "hints" | "transcript" | "scenario";
  meeting: MeetingRecord;
  results: FlowResult[];
  cards: Cards;
  act: Action;
  exit: () => void;
  stop: () => void;
  pending: boolean;
  enableHints: () => void;
  paused: boolean;
  muted: boolean;
  overlay: { checked: boolean; change: (value: boolean) => void };
  lookups: Line[];
  failure: string;
};

function TurnPreview({
  line,
  ru,
  expand,
}: {
  line: Line;
  ru: boolean;
  expand: () => void;
}) {
  const text = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = text.current;
    if (!el) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [line.text, line.speaker_name, ru]);
  return (
    <div className="hm-turn-preview">
      <p ref={text} className="hm-focus-turn">
        <b data-source={line.source}>
          {line.source === "microphone" ? (ru ? "Я" : "Me") : line.speaker_name}
        </b>{" "}
        {line.text}
      </p>
      {clipped && (
        <button
          type="button"
          className="hm-turn-expand"
          title={ru ? "Показать реплику целиком" : "Read full utterance"}
          onClick={expand}
        >
          <ChevronRight size={17} aria-hidden />
        </button>
      )}
    </div>
  );
}

export function FocusView({
  mode,
  meeting,
  results,
  cards,
  act,
  exit,
  stop,
  pending,
  enableHints,
  paused,
  muted,
  overlay,
  lookups,
  failure,
}: Props) {
  const ru = useTranslation().i18n.language.startsWith("ru");
  const lines = useMemo(
    () =>
      meeting.utterances
        .filter((line) => line.text.trim())
        .sort((a, b) => a.start_ms - b.start_ms || a.id - b.id),
    [meeting.utterances],
  );
  const feed = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const jumpToLatest = () => {
    const el = feed.current;
    if (el) el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    setFollowing(true);
  };
  useLayoutEffect(() => {
    if (!following) return;
    const el = feed.current;
    if (!el) return;
    const follow = () => {
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    };
    follow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(follow);
    observer.observe(el);
    return () => observer.disconnect();
  }, [lines, following]);
  const [reading, setReading] = useState<Line | null>(null);
  const detail = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (reading) detail.current?.showModal();
  }, [reading]);
  const [, refresh] = useState(0);
  const [pinId, setPinId] = useState<string | null>(null);
  const now = Date.now();
  const { fresh, pinned, next } = selectCards(results, meeting.id, cards, now);
  const index = Math.max(
    0,
    pinned.findIndex((row) => row.id === pinId),
  );
  const current = pinned[index];
  const latest = [...results]
    .reverse()
    .find((row) => row.meetingId === meeting.id && !row.replay && row.visible);
  const error =
    latest?.status === "error" && latest.at + 60000 > now ? latest : null;
  const expiry = Math.min(
    next ?? Infinity,
    error ? error.at + 60000 : Infinity,
  );
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const handle = window.setTimeout(
      () => refresh((n) => n + 1),
      Math.max(1, expiry - Date.now() + 1),
    );
    return () => window.clearTimeout(handle);
  }, [expiry]);
  function update(action: "pin" | "dismiss", row: FlowResult) {
    if (action === "pin" && !pinned.some((x) => x.id === row.id))
      setPinId(row.id);
    act(action, row);
  }
  const stopLabel = ru ? "Остановить встречу" : "Stop meeting";
  const enableLabel = ru ? "Включить подсказки" : "Enable hints";
  const back = ru
    ? "Вернуться к встрече без остановки записи"
    : "Return to meeting without stopping recording";
  const labels = useMemo(() => {
    const pending = new Map<string, string>();
    for (const line of lookups) {
      const name = lookupTerm(line.text);
      if (!name) continue;
      const key = name.toLowerCase();
      if (!pending.has(key)) pending.set(key, name);
    }
    return Array.from(pending.values());
  }, [lookups]);
  const showLookup = usePending(labels.length > 0);
  const warning = failure || error?.text;
  const status = paused
    ? ru
      ? "Пауза"
      : "Paused"
    : muted
      ? ru
        ? "Микрофон выключен"
        : "Microphone off"
      : mode === "hints"
        ? ru
          ? "Подсказки"
          : "Hints"
        : ru
          ? "Встреча"
          : "Meeting";
  return (
    <section className="hm-focus" data-mode={mode} aria-label={status}>
      <header data-tauri-drag-region className="hm-focus-bar">
        <GripVertical size={17} />
        <span className={paused ? "hm-focus-dot is-paused" : "hm-focus-dot"} />
        {following ? (
          <span>{status}</span>
        ) : (
          <button
            className="hm-jump-latest"
            type="button"
            onClick={jumpToLatest}
          >
            <ArrowDown size={15} />
            {ru ? "К новым" : "Latest"}
          </button>
        )}
        <button
          type="button"
          className="hm-focus-top"
          aria-label={ru ? "Поверх окон" : "Always on top"}
          aria-pressed={overlay.checked}
          title={
            ru
              ? "Показывать встречу поверх других окон"
              : "Keep hints above other windows"
          }
          onClick={() => overlay.change(!overlay.checked)}
        >
          <PanelsTopLeft size={17} aria-hidden />
          <span>{ru ? "Поверх окон" : "Always on top"}</span>
        </button>
        {mode === "transcript" && (
          <button
            type="button"
            className="hm-focus-enable"
            title={enableLabel}
            aria-label={enableLabel}
            disabled={pending}
            onClick={enableHints}
          >
            <Lightbulb size={20} aria-hidden />
          </button>
        )}
        <button
          type="button"
          className="hm-focus-stop"
          aria-label={stopLabel}
          title={stopLabel}
          disabled={pending}
          onClick={stop}
        >
          <Square size={17} fill="currentColor" aria-hidden />
        </button>
        <button
          type="button"
          className="hm-focus-exit"
          aria-label={back}
          title={back}
          onClick={exit}
        >
          <X size={25} />
        </button>
      </header>
      <div
        className="hm-focus-turns"
        ref={feed}
        tabIndex={0}
        role="log"
        aria-label={ru ? "Реплики встречи" : "Transcript"}
        aria-live={following ? "polite" : "off"}
        onScroll={(event) => {
          const el = event.currentTarget;
          setFollowing(el.scrollHeight - el.clientHeight - el.scrollTop <= 3);
        }}
      >
        {!lines.length && (
          <p>{paused ? status : ru ? "Слушаю…" : "Listening…"}</p>
        )}
        {lines.map((line) => (
          <TurnPreview
            key={line.id}
            line={line}
            ru={ru}
            expand={() => setReading(line)}
          />
        ))}
      </div>
      {reading && (
        <dialog
          ref={detail}
          className="hm-turn-detail"
          aria-labelledby="hm-turn-author"
          onClose={() => setReading(null)}
          onClick={(event) => {
            if (event.target === event.currentTarget)
              event.currentTarget.close();
          }}
        >
          <div>
            <header>
              <strong id="hm-turn-author">
                {reading.source === "microphone"
                  ? ru
                    ? "Я"
                    : "Me"
                  : reading.speaker_name}
              </strong>
              <button
                type="button"
                aria-label={ru ? "Закрыть реплику" : "Close utterance"}
                onClick={() => detail.current?.close()}
              >
                <X size={22} />
              </button>
            </header>
            <p>{reading.text}</p>
          </div>
        </dialog>
      )}
      <div className="hm-lookup-slot">
        {warning && (
          <div className="hm-focus-error" role="alert" title={warning}>
            {warning}
          </div>
        )}
        {showLookup && (labels.length > 0 || !warning) && (
          <div
            className="hm-focus-search"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            title={labels.join(" · ")}
          >
            {labels.length ? (
              <>
                <Search size={16} aria-hidden />
                <strong>{ru ? "Ищу" : "Looking up"}</strong>
                <div
                  className="hm-lookup-terms"
                  tabIndex={0}
                  onWheel={(event) => {
                    const el = event.currentTarget;
                    if (
                      el.scrollWidth > el.clientWidth &&
                      Math.abs(event.deltaY) > Math.abs(event.deltaX)
                    )
                      el.scrollLeft += event.deltaY;
                  }}
                >
                  {labels.map((name) => (
                    <span key={name}>{name}</span>
                  ))}
                </div>
              </>
            ) : (
              <>
                <Check size={16} aria-hidden />
                {ru ? "Проверено" : "Checked"}
              </>
            )}
          </div>
        )}
      </div>
      {current && (
        <div
          className="hm-focus-pinned"
          aria-label={ru ? "Закреплённые" : "Pinned"}
        >
          <HintCard
            key={current.id}
            row={current}
            pinned
            act={update}
            previous={() =>
              setPinId(pinned[(index + pinned.length - 1) % pinned.length].id)
            }
            next={() => setPinId(pinned[(index + 1) % pinned.length].id)}
            counter={
              pinned.length > 1 ? index + 1 + " / " + pinned.length : undefined
            }
          />
        </div>
      )}
      <div
        className="hm-focus-fresh"
        aria-live="polite"
        aria-relevant="additions"
      >
        {fresh.map((row) => (
          <HintCard key={row.id} row={row} pinned={false} act={update} />
        ))}
        {mode !== "transcript" &&
          !fresh.length &&
          !current &&
          !error &&
          !failure &&
          !(showLookup && labels.length > 0) && (
            <div className="hm-focus-empty">
              <Lightbulb size={26} strokeWidth={1.6} />
              <span>
                {mode === "scenario"
                  ? ru
                    ? "Здесь появятся результаты сценария"
                    : "Scenario results will appear here"
                  : lines.length
                    ? ru
                      ? "Пока без подсказок"
                      : "No hints yet"
                    : ru
                      ? "Здесь появятся подсказки"
                      : "Hints will appear here"}
              </span>
            </div>
          )}
      </div>
    </section>
  );
}
