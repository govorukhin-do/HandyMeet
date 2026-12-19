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
import { selectCards, type Cards } from "./focus";
import { flow } from "../../flows";
import { usePending } from "../../flows/usePending";
import { selectedTerm } from "./termSelection.ts";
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

type Explanation =
  | { stage: "pending" }
  | { stage: "ready" | "error"; text: string };

function useExplanations(meetingId: number) {
  const [answers, setAnswers] = useState(new Map<string, Explanation>());
  const active = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const requests = active.current;
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, [meetingId]);

  function close(id: string) {
    active.current.get(id)?.abort();
    active.current.delete(id);
    setAnswers((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }

  function request(row: FlowResult, term: string) {
    if (active.current.has(row.id)) return;
    const controller = new AbortController();
    active.current.set(row.id, controller);
    const apply = (answer: Explanation) => {
      if (active.current.get(row.id) !== controller) return;
      if (answer.stage !== "pending") active.current.delete(row.id);
      setAnswers((prev) => new Map(prev).set(row.id, answer));
    };
    apply({ stage: "pending" });
    void flow.explainMore(row, term, controller.signal).then(
      (text) => apply({ stage: "ready", text }),
      (err) =>
        apply({
          stage: "error",
          text: err instanceof Error ? err.message : String(err),
        }),
    );
  }

  return { answers, close, request };
}

function HintCard({
  known,
  explain,
  row,
  pinned,
  act,
  previous,
  next,
  counter,
}: {
  row: FlowResult;
  known: (name: string, row: FlowResult) => void;
  explain: ReturnType<typeof useExplanations>;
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
  const term =
    row.scenarioId === "terms" && row.status === "ok"
      ? row.term || (parts ? title : null)
      : null;
  const answer = explain.answers.get(row.id);
  const progress = usePending(answer?.stage === "pending");
  const more =
    answer?.stage === "pending"
      ? ru
        ? "Отменить"
        : "Cancel"
      : answer?.stage === "ready"
        ? ru
          ? "Свернуть пример"
          : "Hide example"
        : answer?.stage === "error"
          ? ru
            ? "Повторить"
            : "Retry"
          : ru
            ? "Рассказать подробнее"
            : "Tell me more";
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
      <p
        key={answer?.stage}
        tabIndex={0}
        className="hm-focus-body"
        aria-live="polite"
      >
        {answer?.stage === "ready" ? answer.text : body}
        {answer?.stage === "error" && <span role="alert">{answer.text}</span>}
      </p>
      {term && (
        <div className="hm-term-actions">
          <button
            type="button"
            className="hm-more"
            onClick={() => {
              if (answer && answer.stage !== "error")
                return explain.close(row.id);
              if (!pinned) act("pin", row);
              explain.request(row, term);
            }}
          >
            {more}
            {progress && <span aria-hidden className="hm-more-progress" />}
          </button>
          <button
            type="button"
            className="hm-focus-known"
            aria-label={ru ? "Уже знаю" : "I know this"}
            onClick={() => {
              explain.close(row.id);
              known(term, row);
            }}
          >
            {ru ? "Уже знаю" : "I know this"}
          </button>
        </div>
      )}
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
  preview?: { line: Line; text: string };
  known: (name: string, row: FlowResult) => void;
  cancelLookup: (line: Line) => void;
  searchTerm: (line: Line, term: string) => void;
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
        <span data-line-id={line.id}>{line.text}</span>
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

const sizeKey = "handymeet.transcriptHeight";

function useTranscriptHeight(pinned: boolean) {
  const [viewport, setViewport] = useState(window.innerHeight);
  useEffect(() => {
    const resize = () => setViewport(window.innerHeight);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  // Preserve room for the toolbar, pending chips and a readable hint even
  // at the minimum Tauri height. A pinned card takes an additional row.
  const min = 44;
  const max = Math.max(min, viewport - (pinned ? 396 : 280));
  const clamp = (height: number) =>
    Math.min(max, Math.max(min, Math.round(height)));
  const [preferred, setPreferred] = useState<number | null>(() => {
    const stored = Number(localStorage.getItem(sizeKey));
    return stored > 0 && Number.isFinite(stored) ? stored : null;
  });
  const height = clamp(preferred ?? (viewport <= 540 ? 44 : 89));
  const drag = useRef<{
    id: number;
    y: number;
    height: number;
    original: number | null;
  } | null>(null);
  const save = (value: number | null) => {
    setPreferred(value);
    if (value === null) localStorage.removeItem(sizeKey);
    else localStorage.setItem(sizeKey, String(value));
  };
  const ru = useTranslation().i18n.language.startsWith("ru");
  const divider = (
    <div
      className="hm-transcript-size"
      tabIndex={0}
      role="separator"
      aria-label={ru ? "Высота расшифровки" : "Transcript height"}
      aria-orientation="horizontal"
      aria-controls="hm-transcript"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={height}
      aria-valuetext={ru ? height + " пикс." : height + " px"}
      title={
        ru
          ? "Потяните для изменения высоты. Двойной щелчок вернёт исходный размер"
          : "Drag to resize. Double-click to reset"
      }
      onDoubleClick={() => save(null)}
      onKeyDown={(event) => {
        const sizes: Record<string, number | null> = {
          ArrowUp: clamp(height - 22),
          ArrowDown: clamp(height + 22),
          Home: min,
          End: max,
          Enter: null,
        };
        if (!Object.prototype.hasOwnProperty.call(sizes, event.key)) return;
        event.preventDefault();
        save(sizes[event.key]);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        drag.current = {
          id: event.pointerId,
          y: event.clientY,
          height,
          original: preferred,
        };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start && start.id === event.pointerId)
          setPreferred(clamp(start.height + event.clientY - start.y));
      }}
      onPointerUp={(event) => {
        const start = drag.current;
        if (!start || start.id !== event.pointerId) return;
        drag.current = null;
        save(
          event.clientY === start.y
            ? start.original
            : clamp(start.height + event.clientY - start.y),
        );
      }}
      onLostPointerCapture={() => {
        if (drag.current) setPreferred(drag.current.original);
        drag.current = null;
      }}
    />
  );
  return { divider, height, adjusted: preferred !== null };
}

type PickedTerm = {
  id: number;
  term: string;
  x: number;
  y: number;
  detail: boolean;
};
function useTermSelection(meetingId: number, reading: Line | null) {
  const [picked, setPicked] = useState<PickedTerm | null>(null);
  useLayoutEffect(() => {
    setPicked(null);
    const clear = () => setPicked(null);
    const update = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1)
        return clear();
      const range = selection.getRangeAt(0);
      const start = range.startContainer;
      const el = (
        start instanceof window.Element ? start : start.parentElement
      )?.closest<HTMLElement>("[data-line-id]");
      if (!el || !el.contains(range.endContainer) || !el.closest(".hm-focus"))
        return clear();
      const prefix = range.cloneRange();
      prefix.selectNodeContents(el);
      prefix.setEnd(range.startContainer, range.startOffset);
      const startOffset = prefix.toString().length;
      const term = selectedTerm(
        el.textContent ?? "",
        startOffset,
        startOffset + range.toString().length,
      );
      if (!term) return clear();
      const inDetail = !!el.closest(".hm-turn-detail");
      if (!!reading !== inDetail) return clear();
      const rect =
        range.getBoundingClientRect?.() ?? el.getBoundingClientRect();
      // Leave the top toolbar (including Stop) accessible.
      const y = rect.top > 98 ? rect.top - 46 : rect.bottom + 6;
      setPicked({
        id: Number(el.dataset.lineId),
        term,
        detail: inDetail,
        x: Math.max(
          84,
          Math.min(window.innerWidth - 84, rect.left + rect.width / 2),
        ),
        y: Math.max(4, Math.min(window.innerHeight - 46, y)),
      });
    };
    const onScroll = (event: Event) => {
      if (
        event.target instanceof window.Element &&
        event.target.closest(".hm-focus-turns, .hm-turn-detail")
      )
        clear();
    };
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerup", update);
    window.addEventListener("resize", clear);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerup", update);
      window.removeEventListener("resize", clear);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [meetingId, reading]);
  return { picked, clearPicked: () => setPicked(null) };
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
  known,
  preview,
  cancelLookup,
  searchTerm,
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
  const [reading, setReading] = useState<Line | null>(null);
  const detail = useRef<HTMLDialogElement>(null);
  const { picked, clearPicked } = useTermSelection(meeting.id, reading);
  const [following, setFollowing] = useState(true);
  const jumpToLatest = () => {
    const el = feed.current;
    if (el) el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    setFollowing(true);
  };
  useLayoutEffect(() => {
    if (!following || picked || reading) return;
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
  }, [lines, following, picked, reading]);
  useLayoutEffect(() => {
    if (reading) detail.current?.showModal();
  }, [reading]);
  const [, refresh] = useState(0);
  const explain = useExplanations(meeting.id);
  const [pinId, setPinId] = useState<string | null>(null);
  const now = Date.now();
  const { fresh, pinned, next } = selectCards(results, meeting.id, cards, now);
  const index = Math.max(
    0,
    pinned.findIndex((row) => row.id === pinId),
  );
  const current = pinned[index];
  const { divider, height, adjusted } = useTranscriptHeight(!!current);
  const split = mode !== "transcript" || !!current || fresh.length > 0;
  const tooLong = !!picked && picked.term.length > 120;
  const searchButton = picked && (
    <button
      type="button"
      className="hm-search-selection"
      style={{ left: picked.x, top: picked.y }}
      disabled={tooLong}
      title={
        tooLong
          ? ru
            ? "Выделите до 120 символов"
            : "Select up to 120 characters"
          : picked.term
      }
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const target = lines.find((line) => line.id === picked.id);
        if (!target || target.meeting_id !== meeting.id) return;
        searchTerm(target, picked.term);
        clearPicked();
        window.getSelection()?.removeAllRanges();
        if (picked.detail) detail.current?.close();
      }}
    >
      <Search size={16} aria-hidden />
      {tooLong
        ? ru
          ? "До 120 символов"
          : "Max 120 characters"
        : ru
          ? "Искать термин"
          : "Look up term"}
    </button>
  );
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
    else explain.close(row.id);
    act(action, row);
  }
  const stopLabel = ru ? "Остановить встречу" : "Stop meeting";
  const enableLabel = ru ? "Включить подсказки" : "Enable hints";
  const back = ru
    ? "Вернуться к встрече без остановки записи"
    : "Return to meeting without stopping recording";
  const showLookup = usePending(lookups.length > 0);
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
    <section
      className="hm-focus"
      data-mode={mode}
      data-split={split}
      aria-label={status}
    >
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
        id="hm-transcript"
        data-adjusted={split && adjusted}
        style={split && adjusted ? { height } : undefined}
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
      {split && divider}
      {!picked?.detail && searchButton}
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
            <p>
              <span data-line-id={reading.id}>{reading.text}</span>
            </p>
            {picked?.detail && searchButton}
          </div>
        </dialog>
      )}
      {current && (
        <div
          className="hm-focus-pinned"
          aria-label={ru ? "Закреплённые" : "Pinned"}
        >
          <HintCard
            known={known}
            explain={explain}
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
        {preview && (
          <article
            className="hm-focus-card hm-preview"
            aria-label={ru ? "Начало ответа" : "First part of answer"}
          >
            <div className="hm-focus-tools">
              <strong>{preview.line.label}</strong>
              <button
                type="button"
                aria-label={ru ? "Отменить поиск" : "Cancel lookup"}
                onClick={() => cancelLookup(preview.line)}
              >
                <X size={21} />
              </button>
            </div>
            <p className="hm-focus-body">{preview.text}</p>
          </article>
        )}
        {fresh.slice(0, preview ? 1 : 2).map((row) => (
          <HintCard
            known={known}
            explain={explain}
            key={row.id}
            row={row}
            pinned={false}
            act={update}
          />
        ))}
        {mode !== "transcript" &&
          !preview &&
          !fresh.length &&
          !current &&
          !error &&
          !failure &&
          !(showLookup && lookups.length > 0) && (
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
      <div className="hm-lookup-slot">
        {warning && (
          <div className="hm-focus-error" role="alert" title={warning}>
            {warning}
          </div>
        )}
        {showLookup && (lookups.length > 0 || !warning) && (
          <div
            className="hm-focus-search"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {lookups.length ? (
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
                  {lookups.map((line) => {
                    const name = line.label ?? line.text;
                    const cancel = ru
                      ? "Отменить поиск «" + name + "»"
                      : "Cancel lookup for " + name;
                    return (
                      <span
                        className="hm-lookup-chip"
                        key={line.id + "-" + name}
                      >
                        <span title={name}>{name}</span>
                        <button
                          type="button"
                          title={cancel}
                          aria-label={cancel}
                          onClick={() => cancelLookup(line)}
                        >
                          <X size={16} aria-hidden />
                        </button>
                      </span>
                    );
                  })}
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
    </section>
  );
}
