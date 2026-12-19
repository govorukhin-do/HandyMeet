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
import type { Example, useExplanations } from "./useExplanations";
import { usePending } from "../../flows/usePending";
import {
  selectionPosition,
  selectedTerm,
  selectedPassage,
} from "./termSelection.ts";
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

function FoldButton({
  kind,
  collapsed,
  toggle,
}: {
  kind: "hint" | "example";
  collapsed: boolean;
  toggle: () => void;
}) {
  const ru = useTranslation().i18n.language.startsWith("ru");
  return (
    <button
      type="button"
      className={"hm-card-fold hm-" + kind + "-fold"}
      aria-expanded={!collapsed}
      onClick={toggle}
    >
      <ChevronRight size={16} aria-hidden />
      {collapsed ? (ru ? "Раскрыть" : "Expand") : ru ? "Свернуть" : "Collapse"}
    </button>
  );
}

function ExampleResult({
  compact = false,
  task,
  explain,
  ru,
}: {
  compact?: boolean;
  task: Example;
  explain: ReturnType<typeof useExplanations>;
  ru: boolean;
}) {
  const { id, query, row, answer } = task;
  const pending = answer.stage === "pending" || answer.stage === "slow";
  const progress = usePending(pending);
  const [collapsed, setCollapsed] = useState(false);
  const Container = row ? "section" : "article";
  if (compact)
    return (
      <span className="hm-example-result hm-example-status" role="status">
        {progress && <span className="hm-more-progress" aria-hidden />}
        {pending
          ? ru
            ? "Ищу пример…"
            : "Finding example…"
          : answer.stage === "error"
            ? ru
              ? "Ошибка поиска"
              : "Search failed"
            : ru
              ? "Пример готов"
              : "Example ready"}
      </span>
    );
  return (
    <Container
      className={
        row
          ? "hm-example-result hm-inline-example"
          : "hm-focus-card hm-example-result"
      }
    >
      <div className="hm-focus-tools">
        <strong title={query}>
          {ru ? "Пример" : "Example"}
          {!row && " · " + query}
        </strong>
        <FoldButton
          kind="example"
          collapsed={collapsed}
          toggle={() => setCollapsed((v) => !v)}
        />
        {progress && <span className="hm-more-progress" aria-hidden />}
        {answer.stage === "error" && (
          <button
            className="hm-example-retry"
            type="button"
            onClick={() => {
              setCollapsed(false);
              explain.request(query, row, id);
            }}
          >
            {ru ? "Повторить" : "Retry"}
          </button>
        )}
        {pending ? (
          <button
            type="button"
            className="hm-example-cancel"
            onClick={() => explain.close(id)}
          >
            {ru ? "Отменить" : "Cancel"}
          </button>
        ) : (
          <button
            type="button"
            className="hm-example-dismiss"
            aria-label={ru ? "Закрыть пример" : "Dismiss example"}
            onClick={() => explain.close(id)}
          >
            <X size={21} />
          </button>
        )}
      </div>
      {!collapsed && (
        <p
          className="hm-focus-body"
          tabIndex={0}
          role={answer.stage === "error" ? "alert" : undefined}
        >
          {answer.stage === "pending"
            ? ru
              ? "Ищу пример…"
              : "Finding example…"
            : answer.stage === "slow"
              ? ru
                ? "Всё ещё ищу…"
                : "Still looking…"
              : "text" in answer
                ? answer.text
                : null}
        </p>
      )}
    </Container>
  );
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
  const [collapsed, setCollapsed] = useState(false);
  const task = explain.answers.get(row.id);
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
  return (
    <article className="hm-focus-card" aria-label={title}>
      {counter && (
        <div className="hm-pin-nav">
          <button
            aria-label={ru ? "Предыдущая закреплённая" : "Previous pinned hint"}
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
        </div>
      )}
      <div className="hm-focus-tools">
        <strong title={title}>{title}</strong>
        <FoldButton
          kind="hint"
          collapsed={collapsed}
          toggle={() => setCollapsed((v) => !v)}
        />
        <PinHint pin={pinned} onClick={() => act("pin", row)} />
        <button
          type="button"
          className="hm-focus-dismiss"
          aria-label={close}
          title={close}
          onClick={() => {
            if (task) explain.close(task.id);
            act("dismiss", row);
          }}
        >
          <X size={24} />
        </button>
      </div>
      {!collapsed && <p className="hm-focus-body">{body}</p>}
      {task && (
        <ExampleResult
          key={task.id}
          compact={collapsed}
          task={task}
          explain={explain}
          ru={ru}
        />
      )}
      {!collapsed && term && (
        <div className="hm-term-actions">
          {!task && (
            <button
              type="button"
              className="hm-more"
              onClick={() => explain.request(term, row, row.id)}
            >
              {ru ? "Рассказать подробнее" : "Tell me more"}
            </button>
          )}
          <button
            type="button"
            className="hm-focus-known"
            aria-label={ru ? "Уже знаю" : "I know this"}
            onClick={() => {
              if (task) explain.close(task.id);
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
  explain: ReturnType<typeof useExplanations>;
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

function TurnPreview({ line, ru }: { line: Line; ru: boolean }) {
  function selectTurn(turn: HTMLElement) {
    const text = turn.querySelector("[data-line-id]");
    if (text) window.getSelection()?.selectAllChildren(text);
  }
  return (
    <div className="hm-turn-preview">
      <p
        className="hm-focus-turn"
        tabIndex={0}
        role="button"
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            selectTurn(event.currentTarget);
          }
        }}
        onClick={(event) => {
          if (window.getSelection()?.isCollapsed !== false)
            selectTurn(event.currentTarget);
        }}
      >
        <b data-source={line.source}>
          {line.source === "microphone" ? (ru ? "Я" : "Me") : line.speaker_name}
        </b>{" "}
        <span data-line-id={line.id}>{line.text}</span>
      </p>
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
  // at the minimum Tauri height.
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
  text: string;
  id: number;
  term: string;
  position: ReturnType<typeof selectionPosition>;
  multiple: boolean;
};
function useTermSelection(meetingId: number) {
  const [picked, setPicked] = useState<PickedTerm | null>(null);
  useLayoutEffect(() => {
    setPicked(null);
    const clear = () => setPicked(null);
    let selecting = false;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        !document.querySelector(".hm-selected-actions")
      )
        return;
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
      clear();
    };
    const begin = (e: PointerEvent) => {
      if (
        e.target instanceof window.Element &&
        e.target.closest(".hm-focus-turns")
      ) {
        selecting = true;
        clear();
      } else if (
        e.target instanceof window.Element &&
        !e.target.closest(".hm-selected-actions") &&
        document.querySelector(".hm-selected-actions")
      ) {
        window.getSelection()?.removeAllRanges();
        clear();
      }
    };
    const end = () => {
      selecting = false;
      update();
    };
    const update = () => {
      if (selecting) return;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1)
        return clear();
      const range = selection.getRangeAt(0);
      const scope = document.querySelector(".hm-focus-turns");
      if (
        !scope ||
        !scope.contains(range.startContainer) ||
        !scope.contains(range.endContainer)
      )
        return clear();
      // Intersect text spans individually so author labels and action buttons
      // never become input. Both offsets are UTF-16 indices into a single text node.
      const parts = Array.from(
        scope.querySelectorAll<HTMLElement>("[data-line-id]"),
      ).flatMap((el) => {
        const node = el.firstChild;
        if (!node || !range.intersectsNode(node)) return [];
        const text = node.textContent ?? "";
        const start = range.startContainer === node ? range.startOffset : 0;
        const end = range.endContainer === node ? range.endOffset : text.length;
        return start < end ? [{ text, start, end, el }] : [];
      });
      const text = selectedPassage(parts);
      if (!text) return clear();
      const backwards =
        selection.focusNode === range.startContainer &&
        selection.focusOffset === range.startOffset;
      const edge = backwards ? parts[0] : parts[parts.length - 1];
      // Measure just the endpoint text. A multi-line range's bounding box
      // includes gaps, speaker labels and lines far from the pointer.
      const fragment = document.createRange();
      fragment.setStart(edge.el.firstChild!, edge.start);
      fragment.setEnd(edge.el.firstChild!, edge.end);
      const bounds = scope.getBoundingClientRect();
      const rects = Array.from(fragment.getClientRects?.() ?? []).filter(
        (r) => r.width > 0 && r.bottom > bounds.top && r.top < bounds.bottom,
      );
      const row =
        (backwards ? rects[0] : rects[rects.length - 1]) ??
        edge.el.getBoundingClientRect();
      if (
        bounds.height &&
        (row.bottom <= bounds.top || row.top >= bounds.bottom)
      )
        return clear();
      const term = parts
        .map((part) => selectedTerm(part.text, part.start, part.end))
        .filter(Boolean)
        .join(" ");
      setPicked({
        id: Number(parts[0].el.dataset.lineId),
        text,
        term,
        multiple: parts.length > 1,
        position: selectionPosition(
          row,
          backwards,
          window.innerWidth,
          window.innerHeight,
        ),
      });
    };
    const onScroll = (event: Event) => {
      if (
        event.target instanceof window.Element &&
        event.target.closest(".hm-focus-turns")
      )
        update();
    };
    window.addEventListener("keydown", escape);
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", begin);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
    window.addEventListener("resize", update);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", escape);
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", begin);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
      window.removeEventListener("resize", update);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [meetingId]);
  return { picked, clearPicked: () => setPicked(null) };
}

export function FocusView({
  explain,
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
  const { picked, clearPicked } = useTermSelection(meeting.id);
  const [following, setFollowing] = useState(true);
  const jumpToLatest = () => {
    const el = feed.current;
    if (el) el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    setFollowing(true);
  };
  useLayoutEffect(() => {
    if (!following || picked) return;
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
  }, [lines, following, picked]);
  const [, refresh] = useState(0);
  const [pinId, setPinId] = useState<string | null>(null);
  const now = Date.now();
  const tasks = Array.from(explain.answers.values());
  const standalone = tasks.filter((task) => !task.row).reverse();
  const { fresh, pinned, next } = selectCards(
    results,
    meeting.id,
    cards,
    now,
    tasks.flatMap((task) => (task.row ? [task.row] : [])),
  );
  const index = Math.max(
    0,
    pinned.findIndex((row) => row.id === pinId),
  );
  const current = pinned[index];
  const { divider, height, adjusted } = useTranscriptHeight(!!current);
  const split =
    mode !== "transcript" ||
    !!current ||
    fresh.length > 0 ||
    explain.answers.size > 0;
  const freshRef = useRef<HTMLDivElement>(null);
  const taskCount = standalone.length;
  const beforeCount = useRef(0);
  useLayoutEffect(() => {
    if (taskCount > beforeCount.current && freshRef.current)
      freshRef.current.scrollTop = 0;
    beforeCount.current = taskCount;
  }, [taskCount]);
  function finishSelection() {
    clearPicked();
    window.getSelection()?.removeAllRanges();
  }
  const tooLong = !!picked && picked.term.length > 120;
  const searchButton = picked && (
    <div
      className="hm-selected-actions"
      role="group"
      aria-label={ru ? "Действия с выделением" : "Selection actions"}
      style={picked.position}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className="hm-search-selection"
        disabled={tooLong || !picked.term}
        title={
          tooLong
            ? ru
              ? "Выделите до 120 символов"
              : "Select up to 120 characters"
            : picked.term
        }
        onClick={() => {
          const target = lines.find((line) => line.id === picked.id);
          if (!target || target.meeting_id !== meeting.id) return;
          // Keep the anchor for attribution, but send only selected words
          // when a term crosses a transcript boundary.
          searchTerm(
            picked.multiple ? { ...target, text: picked.term } : target,
            picked.term,
          );
          finishSelection();
        }}
      >
        {ru ? "Искать термин" : "Look up term"}
      </button>
      <button
        type="button"
        className="hm-find-example"
        disabled={picked.text.length > 4000}
        title={
          picked.text.length > 4000
            ? ru
              ? "Выделите до 4000 символов"
              : "Select up to 4000 characters"
            : undefined
        }
        onClick={() => {
          explain.request(picked.text);
          finishSelection();
        }}
      >
        {ru ? "Найти пример" : "Find example"}
      </button>
    </div>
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
          <TurnPreview key={line.id} line={line} ru={ru} />
        ))}
      </div>
      {split && divider}
      {searchButton}
      <div ref={freshRef} className="hm-card-feed">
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
                pinned.length > 1
                  ? index + 1 + " / " + pinned.length
                  : undefined
              }
            />
          </div>
        )}
        <div
          className="hm-focus-fresh"
          aria-live="polite"
          aria-relevant="additions"
        >
          {standalone.map((task) => (
            <ExampleResult
              key={task.id}
              task={task}
              explain={explain}
              ru={ru}
            />
          ))}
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
          {fresh.map((row) => (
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
            !taskCount &&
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
