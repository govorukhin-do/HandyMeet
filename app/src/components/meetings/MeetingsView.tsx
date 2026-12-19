import {
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  useRef,
} from "react";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { usePending } from "../../flows/usePending";
import * as shortcutApi from "@tauri-apps/plugin-global-shortcut";
import { bindKeys, type KeyAction } from "./meetingKeys";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeft,
  CalendarDays,
  ChevronDown,
  Copy,
  Download,
  FolderOpen,
  Scan,
  Mic,
  MicOff,
  Maximize2,
  GripVertical,
  Monitor,
  Pause,
  Play,
  RotateCcw,
  Square,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import {
  commands,
  events,
  type MeetingRecord,
  type MeetingListItem,
} from "@/bindings";
import { Button } from "../ui/Button";
import { flow, useFlows, isHintScenario } from "../../flows";
import { needsExternal } from "./editor";
import { useQuickStart } from "./useQuickStart";
import { useGrowOverlay } from "./useGrowOverlay";
import { useOverlaySetting } from "./HintOverlay";
import { ModePicker } from "./ModePicker";
import { AssistantSelector } from "./AssistantSelector";
import {
  defaultMode,
  refineKey,
  rememberMode,
  summaryMode,
} from "../../flows/recognition";
import { meetingSummaryFocus } from "../../flows/types";
import { SummaryFocus } from "./SummaryFocus";
import { NotesView } from "./NotesView";
import "./meeting.css";
import { useExplanations } from "./useExplanations";
import { FocusView, PinHint } from "./FocusView";
import { emptyCards, updateCards, splitHint } from "./focus";

type Controls = { muted: boolean; paused: boolean };
function unwrap<T>(
  result: { status: "ok"; data: T } | { status: "error"; error: string },
): T {
  if (result.status === "error") throw Error(result.error);
  return result.data;
}
// The stop command and meeting-state event can arrive in either order.
// A stale response must not erase the last spoken turns or completed notes.
function mergeMeeting(
  current: MeetingRecord | null,
  incoming: MeetingRecord,
): MeetingRecord {
  if (!current || current.id !== incoming.id) return incoming;
  const phase = { recording: 0, processing: 1, done: 2 };
  const keep =
    phase[current.status] > phase[incoming.status] ||
    (current.status === "done" &&
      ((!!current.notes.summary && !incoming.notes.summary) ||
        (current.notes.method === "model" &&
          incoming.notes.method !== "model")));
  const latest = keep ? current : incoming;
  const other = keep ? incoming : current;
  const ids = new Set(latest.utterances.map((u) => u.id));
  const missing = other.utterances.filter((u) => !ids.has(u.id));
  if (!missing.length) return latest;
  const speakers = new Set(latest.speakers.map((s) => s.speaker_id));
  return {
    ...latest,
    speakers: [
      ...latest.speakers,
      ...other.speakers.filter((s) => !speakers.has(s.speaker_id)),
    ],
    utterances: [...latest.utterances, ...missing].sort(
      (a, b) => a.start_ms - b.start_ms || a.id - b.id,
    ),
  };
}

function clock(ms: number) {
  const n = Math.max(0, Math.floor(ms / 1000));
  return (
    String(Math.floor(n / 60)).padStart(2, "0") +
    ":" +
    String(n % 60).padStart(2, "0")
  );
}
function Timer({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return <span className="font-mono text-xs">{clock(now - start)}</span>;
}
let keysReleased = Promise.resolve();
const keyPreference = "handymeet.shortcuts";
export function MeetingsView({
  history,
  editScenario,
  openMeeting,
  openHistory,
  setStatus,
  reveal,
  compact,
  setCompact,
  quick,
  setQuick,
  meetingPage,
}: {
  meetingPage: boolean;
  quick: boolean;
  setQuick: (value: boolean) => void;
  compact: boolean;
  setCompact: (value: boolean) => void;
  history: boolean;
  editScenario: (id?: string) => void;
  openMeeting: () => void;
  openHistory: () => void;
  setStatus: (value: "idle" | "paused" | "recording") => void;
  reveal?: () => void;
}) {
  const [keys, setKeys] = useState(false);
  useEffect(() => {
    let connected = true,
      received = false;
    const subscription = listen<boolean>(
      "meeting-shortcuts-changed",
      ({ payload }) => {
        if (!connected) return;
        received = true;
        setKeys(payload);
      },
    );
    void subscription
      .then(async () => {
        if (!connected) return;
        const stored = await invoke<boolean | null>("meeting_get_shortcuts");
        if (!connected || received) return;
        const enabled = stored ?? localStorage.getItem(keyPreference) === "on";
        if (stored == null && enabled)
          await invoke("meeting_set_shortcuts", { enabled });
        if (connected && !received) setKeys(enabled);
      })
      .catch((e) => {
        if (connected) setFailed(String(e));
      });
    return () => {
      connected = false;
      void subscription.then((dispose) => dispose()).catch(console.error);
    };
  }, []);
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "meet" });
  const ru = i18n.language.startsWith("ru");
  const { scenarios, activeIds, results, busy, error, pendingHints, preview } =
    useFlows();
  const overlay = useOverlaySetting(compact, quick);

  const [list, setList] = useState<MeetingListItem[]>([]);
  // Live events always target the session, even while the archive is open.
  const [session, setSession] = useState<MeetingRecord | null>(null);
  const [archive, setArchive] = useState<MeetingRecord | null>(null);
  const active = history ? archive : session;
  const live = session?.status === "recording";
  const setActive = history ? setArchive : setSession;
  const archived = list.filter(
    (m) => m.status === "done" && m.id !== session?.id,
  );
  const [controls, setControls] = useState<Controls>({
    muted: false,
    paused: false,
  });
  const [pending, setPending] = useState(true);
  const [checkingSession, setCheckingSession] = useState(true);
  const [failed, setFailed] = useState("");
  const [message, setMessage] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<"lines" | "hints" | "notes">("lines");
  const [confirm, setConfirm] = useState(false);
  const [speaker, setSpeaker] = useState("");
  const [draft, setDraft] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const recording = active?.status === "recording";
  const processing = active?.status === "processing";
  const [cards, setCards] = useState(emptyCards);
  const liveFocus = live ? session.id : null;
  const explain = useExplanations(liveFocus ?? 0);
  const hintMode = scenarios.some(
    (s) => activeIds.includes(s.id) && isHintScenario(s),
  );
  const focusMeeting = history ? null : liveFocus;
  useGrowOverlay(compact && !quick && meetingPage && focusMeeting !== null);
  useLayoutEffect(() => {
    setStatus(!live ? "idle" : controls.paused ? "paused" : "recording");
  }, [live, controls.paused, setStatus]);
  useLayoutEffect(() => {
    setCards(emptyCards);
  }, [session?.id]);
  // Open once per recording, including a meeting with no assistant enabled.
  // A new transcript, timeout or settings update must not undo an exit.
  useLayoutEffect(() => {
    if (liveFocus !== null) openMeeting();
    setCompact(liveFocus !== null);
  }, [liveFocus, openMeeting, setCompact]);
  const allResults = results.filter((r) => r.meetingId === active?.id);
  const hints = allResults
    .filter(
      (r) =>
        (r.visible && r.status === "ok" && r.text.trim()) ||
        r.status === "error",
    )
    .reverse();
  const selected = scenarios.filter((s) => activeIds.includes(s.id));
  const summaryWish = Array.from(meetingSummaryFocus(selected));
  const external = selected.some(needsExternal);
  const progress = usePending(pending || busy > 0);
  const lookups = useMemo(
    () =>
      pendingHints.filter(
        (line) => line.meeting_id === focusMeeting && !!line.label,
      ),
    [pendingHints, focusMeeting],
  );
  const reload = useCallback(
    async () => setList(unwrap(await commands.listMeetings())),
    [],
  );
  const report = useCallback((error: unknown) => setFailed(String(error)), []);
  const { restore } = useQuickStart(
    setQuick,
    quick,
    meetingPage && !session && !checkingSession && !pending && !compact,
    report,
  );
  const running = useRef(false);
  const run = async (fn: () => Promise<void>) => {
    if (pending || running.current) return;
    running.current = true;
    setPending(true);
    setFailed("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      report(e);
    } finally {
      running.current = false;
      setPending(false);
    }
  };
  useEffect(() => {
    let alive = true;
    const unlisten = events.meetingUtteranceEvent.listen(
      ({ payload: { utterance: u } }) => {
        if (!alive) return;
        setSession((record) => {
          if (
            !record ||
            record.id !== u.meeting_id ||
            record.utterances.some((x) => x.id === u.id)
          )
            return record;
          const speakers = record.speakers.some(
            (s) => s.speaker_id === u.speaker_id,
          )
            ? record.speakers
            : [
                ...record.speakers,
                { speaker_id: u.speaker_id, display_name: u.speaker_name },
              ];
          return { ...record, speakers, utterances: [...record.utterances, u] };
        });
      },
    );
    const unsub = events.meetingStateEvent.listen(
      ({ payload: { meeting } }) => {
        if (!alive) return;
        if (meeting.status === "done") {
          setArchive((current) =>
            current?.id === meeting.id
              ? mergeMeeting(current, meeting)
              : current,
          );
        }
        setSession((current) =>
          meeting.status === "recording" || current?.id === meeting.id
            ? mergeMeeting(current, meeting)
            : current,
        );
        void reload().catch(report);
      },
    );
    void unlisten.catch(report);
    void unsub.catch(report);
    const init = async () => {
      const current = unwrap(await commands.getActiveMeeting());
      if (!alive) return;
      if (current) {
        setSession((previous) => mergeMeeting(previous, current));
        setControls(await invoke<Controls>("meeting_get_control"));
      }
      await reload();
    };
    void init()
      .catch(report)
      .finally(() => {
        if (alive) {
          setCheckingSession(false);
          setPending(false);
        }
      });
    return () => {
      alive = false;
      void unlisten.then((fn) => fn()).catch(report);
      void unsub.then((fn) => fn()).catch(report);
    };
  }, [reload, report]);
  useEffect(() => {
    setConfirm(false);
    setMessage("");
    setSpeaker("");
    setExpanded(false);
    setTab(history && active ? "notes" : "lines");
    follow.current = true;
    if (active?.id) void flow.history(active.id).catch(report);
  }, [active?.id, history, report]);
  useEffect(() => {
    const e = scroll.current;
    if (e && follow.current && recording && tab === "lines")
      e.scrollTop = e.scrollHeight;
  }, [active?.utterances.length, recording, tab, compact]);
  useLayoutEffect(() => {
    if (session?.status !== "done") return;
    flow.finishMeeting(session.id);
    setArchive((current) => mergeMeeting(current, session));
    setSession(null);
    openHistory();
  }, [session, openHistory]);
  useEffect(() => {
    if (!history) setArchive(null);
  }, [history]);
  function start() {
    if (session || pending) return;
    void run(async () => {
      await restore();
      const mode = defaultMode();
      const m = unwrap(
        await commands.startMeeting({
          summary_focus: summaryWish.slice(0, 1600).join(""),
          title: t("meeting") + " · " + new Date().toLocaleString(),
          your_name: null,
          system_audio_device: null,
          use_codex: mode !== "local",
          automatic_codex: mode === "cloud",
          summary_mode: summaryMode(),
          refine_audio: localStorage.getItem(refineKey) === "true",
        }),
      );
      rememberMode(m.id, mode);
      if (mode !== "cloud" && activeIds.includes("terms"))
        void invoke("detect_terms", { text: "" }).catch(report);
      setControls({ muted: false, paused: false });
      openMeeting();
      setSession((previous) => mergeMeeting(previous, m));
      await reload();
    });
  }
  function stop() {
    void run(async () => {
      const stopped = unwrap(await commands.stopMeeting());
      flow.finishMeeting(stopped.id);
      setSession((current) =>
        current?.id === stopped.id ? mergeMeeting(current, stopped) : current,
      );
      await reload();
    });
  }
  function control(patch: Partial<Controls>) {
    void run(async () => {
      setControls(
        await invoke<Controls>("meeting_set_control", {
          ...controls,
          ...patch,
        }),
      );
    });
  }
  function select(ids: string[]) {
    try {
      flow.setActive(ids);
      setFailed("");
    } catch (e) {
      report(e);
    }
  }
  const handleDelete = () => {
    if (!active || recording || processing) return;
    if (!confirm) {
      setConfirm(true);
      return;
    }
    void run(async () => {
      flow.cancel(active.id);
      unwrap(await commands.deleteMeeting(active.id));
      flow.forget(active.id);
      setActive(null);
      await reload();
    });
  };
  const replay = () => {
    if (live || !active || recording || processing || !activeIds.length) return;
    if (external && !window.confirm(t("confirmSend"))) return;
    setTab("hints");
    void flow.replay(active.id, active.utterances, activeIds).catch(report);
  };
  const onKey = useRef<(name: KeyAction) => void>(() => {});
  onKey.current = (key) => {
    if (pending || session?.status === "processing") return;
    if (key === "pause" && !live) return;
    reveal?.();
    if (key === "pause") control({ paused: !controls.paused });
    else if (live) stop();
    else start();
  };
  useEffect(() => {
    if (!keys) return;
    let live = true;
    let bound: ReturnType<typeof bindKeys> | undefined;
    void keysReleased.then(() => {
      if (!live) return;
      bound = bindKeys(
        shortcutApi,
        (key) => onKey.current(key),
        (e) => {
          if (!live) {
            console.error(e);
            return;
          }
          setFailed(t("keyConflict") + " " + String(e));
          void invoke("meeting_set_shortcuts", { enabled: false }).catch(
            report,
          );
          setKeys(false);
        },
      );
    });
    return () => {
      live = false;
      if (bound) keysReleased = bound.dispose();
    };
  }, [keys, t, report]);
  const warning = external && (
    <p className="text-warning text-xs mt-1 max-h-12 overflow-y-auto">
      {t("external")} ·{" "}
      {selected
        .filter(needsExternal)
        .map((s) => s.name)
        .join(", ")}
    </p>
  );
  const modes = (
    <div className="hm-modes hm-modes-live">
      <div className="flex gap-2 items-center flex-wrap">
        <button
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-1 gap-1.5 items-center text-sm"
        >
          <Workflow size={16} className="shrink-0" />
          <span className="font-semibold truncate">
            {selected.length
              ? selected
                  .map((s) =>
                    s.id === "terms"
                      ? ru
                        ? "Подсказки"
                        : "Hints"
                      : s.id === "ajtb-interview"
                        ? ru
                          ? "Интервью AJTBD"
                          : "AJTBD interview"
                        : s.name,
                  )
                  .join(" + ")
              : ru
                ? "Обычная встреча"
                : "Regular meeting"}
          </span>
          <ChevronDown size={15} className="shrink-0" />
        </button>
        {recording && (
          <label className="hm-check" title={t("capture")}>
            <input
              type="checkbox"
              checked={overlay.checked}
              onChange={(e) => overlay.change(e.target.checked)}
            />
            {t("float")}
          </label>
        )}
        {focusMeeting !== null && (
          <button
            className="hm-focus-open"
            onClick={() => setCompact(true)}
            title={ru ? "Открыть оверлей встречи" : "Open meeting overlay"}
          >
            <Scan size={17} />
            {ru ? "Компактно" : "Compact"}
          </button>
        )}
      </div>
      {expanded && (
        <ModePicker
          select={select}
          report={report}
          onConfigure={editScenario}
        />
      )}
      {warning}
    </div>
  );
  const replayButton = active && !recording && !processing && (
    <Button
      size="sm"
      variant="secondary"
      disabled={
        pending ||
        live ||
        !activeIds.length ||
        !active.utterances.length ||
        !!busy
      }
      onClick={replay}
    >
      <RotateCcw size={13} />
      {t("replay")}
    </Button>
  );
  const controlsBar = (
    <div className="flex gap-1.5 items-center flex-wrap">
      {!recording && (
        <Button
          size="sm"
          variant="secondary"
          disabled={pending || processing}
          onClick={() => {
            setActive(null);
            setMessage("");
            setFailed("");
          }}
          className="hm-history-back"
          title={t("back")}
        >
          <ArrowLeft size={17} aria-hidden />
          {ru ? "Назад" : "Back"}
        </Button>
      )}
      <h1
        className="truncate min-w-12 flex-1 text-sm font-semibold"
        title={active?.title}
      >
        {active?.title}
      </h1>
      {recording && active && (
        <>
          <span className={controls.paused ? "text-warning" : "text-error"}>
            {controls.paused ? t("pauseState") : null}{" "}
            <Timer start={active.started_at} />
          </span>
          <Button
            size="sm"
            variant={controls.muted ? "danger" : "secondary"}
            aria-pressed={controls.muted}
            disabled={pending}
            onClick={() => control({ muted: !controls.muted })}
            title={controls.muted ? t("unmute") : t("mute")}
          >
            {controls.muted ? <MicOff size={16} /> : <Mic size={16} />}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="hm-pause"
            title={controls.paused ? t("resume") : t("pause")}
            onClick={() => control({ paused: !controls.paused })}
            disabled={pending}
          >
            {controls.paused ? <Play size={16} /> : <Pause size={16} />}
          </Button>
          <Button size="sm" variant="danger" onClick={stop} disabled={pending}>
            <Square size={13} />
            {t("stop")}
          </Button>
        </>
      )}
    </div>
  );
  useEffect(() => {
    // A recording can also be started by a shortcut or a backend event.
    if (quick && (session || overlay.failure) && !pending)
      void restore().catch(report);
  }, [quick, session, overlay.failure, pending, restore, report]);
  const folderButton = (
    <button
      type="button"
      className="hm-folder"
      title={t("folder")}
      aria-label={t("folder")}
      disabled={pending}
      onClick={() =>
        void run(async () => {
          await invoke<void>("flow_folder");
        })
      }
    >
      <FolderOpen size={19} aria-hidden />
    </button>
  );
  const rootHeading = (title: string) => (
    <header className="hm-root-heading">
      <h1 className="hm-root-title">{title}</h1>
      {progress && (
        <span role="status" className="text-xs text-ink-2">
          {t("wait")}
        </span>
      )}
      {history && folderButton}
    </header>
  );
  const failure = failed || error || overlay.failure;
  const activity = (
    <div className="hm-activity flex items-center gap-1 text-xs text-ink-2">
      {progress && (
        <span role="status">
          {busy ? t("process") + " · " + busy : t("wait")}
        </span>
      )}
      {busy > 0 && progress && active && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => flow.cancel(active.id)}
        >
          {t("cancelFlow")}
        </Button>
      )}
      {message && <span role="status">{message}</span>}
      {history && active && folderButton}
      {active && (
        <>
          <Button
            size="sm"
            variant="secondary"
            disabled={pending}
            title={t("copy")}
            onClick={() =>
              void run(async () => {
                await navigator.clipboard.writeText(
                  unwrap(await commands.exportMeetingMarkdown(active.id)),
                );
                setMessage(t("copied"));
              })
            }
          >
            <Copy size={14} />
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={pending}
            title={t("export")}
            onClick={() =>
              void run(async () => {
                if (unwrap(await commands.saveMeetingMarkdown(active.id)))
                  setMessage(t("saved"));
              })
            }
          >
            <Download size={14} />
          </Button>
        </>
      )}
    </div>
  );
  if (quick) {
    const expand = () => void run(restore);
    const hideQuick = () =>
      void run(async () => {
        await restore();
        await getCurrentWindow().hide();
      });
    return (
      <div
        className="hm hm-quick-bar"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            expand();
          }
        }}
      >
        <div
          className="hm-quick-grip"
          data-tauri-drag-region
          title={ru ? "Перетащить" : "Drag"}
        >
          <GripVertical size={19} aria-hidden />
        </div>
        <button
          type="button"
          className="hm-quick-start-now"
          disabled={pending || !!session}
          onClick={start}
          title={
            failure ||
            [t("privacy"), ...selected.map((s) => s.name)].join(" · ")
          }
        >
          <Mic size={19} aria-hidden />
          {t("start")}
        </button>
        <button
          type="button"
          className="hm-quick-restore"
          title={ru ? "Развернуть встречу" : "Expand meeting"}
          onClick={expand}
          disabled={pending}
        >
          <Maximize2 size={18} aria-hidden />
        </button>
        <button
          type="button"
          className="hm-quick-hide"
          title={ru ? "Скрыть в трей" : "Hide to tray"}
          onClick={hideQuick}
          disabled={pending}
        >
          <X size={20} aria-hidden />
        </button>
      </div>
    );
  }
  if (compact && active && focusMeeting !== null) {
    return (
      <FocusView
        explain={explain}
        mode={hintMode ? "hints" : activeIds.length ? "scenario" : "transcript"}
        meeting={active}
        results={results}
        cards={cards}
        act={(action, row) =>
          setCards((previous) => updateCards(previous, action, row))
        }
        stop={stop}
        pending={pending}
        enableHints={() => {
          select(["terms"]);
          void flow.suggestRecent(active.id).catch(report);
        }}
        exit={() => setCompact(false)}
        paused={controls.paused}
        muted={controls.muted}
        overlay={overlay}
        lookups={lookups}
        preview={
          preview && lookups.includes(preview.line) ? preview : undefined
        }
        known={(name, row) => {
          try {
            flow.markKnown(name);
            setCards((previous) => updateCards(previous, "dismiss", row));
          } catch (e) {
            report(e);
          }
        }}
        cancelLookup={flow.cancelLookup}
        searchTerm={(line, term) => {
          void flow.searchTerm(line, term).catch(report);
        }}
        failure={failure}
      />
    );
  }
  return (
    <div className="hm hm-meeting flex flex-col gap-2 w-full min-h-0 h-full">
      {history && active && controlsBar}
      {failure && (
        <div role="alert" className="hm-error flex items-start gap-2">
          <span className="flex-1">{failure}</span>
          <button
            title={t("close")}
            onClick={() => {
              setFailed("");
              flow.clearError();
              if (overlay.failure) overlay.change(false);
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {!history && (active || (checkingSession && progress)) && activity}
      {checkingSession && !active ? null : !active && !history ? (
        <section key="start" className="hm-start-screen">
          <div className="hm-quick-start hm-root-list">
            {rootHeading(
              ru
                ? "Начать встречу со сценарием"
                : "Start a meeting with a scenario",
            )}
            <ModePicker
              select={select}
              report={report}
              onConfigure={editScenario}
            />
            {summaryWish.length > 1600 && (
              <p role="status" className="text-sm text-ink-2">
                {ru
                  ? "В итоги попадут первые 1600 символов пожеланий. Их можно изменить во время встречи."
                  : "Only the first 1600 characters of your requests will be used. You can edit them during the meeting."}
              </p>
            )}
            {warning}
            <AssistantSelector />
          </div>
          <button
            type="button"
            title={t("privacy")}
            className="hm-start"
            disabled={pending}
            onClick={start}
          >
            <Mic size={22} aria-hidden />
            {t("start")}
          </button>
        </section>
      ) : !active ? (
        <section key="history" className="hm-history hm-root-list">
          {rootHeading(t("history"))}
          {!pending && !archived.length && (
            <p className="text-sm text-ink-2 py-4">{t("empty")}</p>
          )}
          {archived.map((m) => (
            <button
              key={m.id}
              className="hm-history-row"
              disabled={pending}
              onClick={() =>
                void run(async () => {
                  const item = unwrap(await commands.getMeeting(m.id));
                  if (item.status === "done") setArchive(item);
                })
              }
            >
              <CalendarDays size={20} aria-hidden />
              <span>
                <strong>{m.title}</strong>
                <small>
                  {new Date(m.started_at).toLocaleString()} ·{" "}
                  {m.utterance_count} {t("linesUnit")}
                </small>
              </span>
            </button>
          ))}
        </section>
      ) : (
        <>
          {!history && controlsBar}
          {!history && modes}
          {recording && <AssistantSelector meetingId={active.id} />}
          <nav className="hm-tabs flex items-center gap-1 border-b border-line pb-2 flex-wrap">
            <button
              className="hm-chip"
              aria-pressed={tab === "lines"}
              onClick={() => {
                setTab("lines");
                follow.current = true;
              }}
            >
              {t("lines")} · {active.utterances.length}
            </button>
            <button
              className="hm-chip"
              aria-pressed={tab === "hints"}
              onClick={() => setTab("hints")}
            >
              {t("hints")} · {hints.length}
            </button>
            <button
              className="hm-chip"
              aria-pressed={tab === "notes"}
              onClick={() => setTab("notes")}
            >
              {t("notes")}
            </button>
          </nav>
          <div
            key={tab}
            className="hm-feed overflow-y-auto select-text flex-1 pe-1 space-y-3"
            ref={scroll}
            onScroll={(e) => {
              const v = e.currentTarget;
              follow.current =
                v.scrollHeight - v.scrollTop - v.clientHeight < 56;
            }}
          >
            {tab === "lines" && (
              <>
                {!active.utterances.length && (
                  <p className="text-ink-2 text-sm">
                    {recording ? t("listen") : t("noText")}
                  </p>
                )}
                {active.utterances.map((u) => (
                  <section key={u.id} className="flex items-start gap-2">
                    <span
                      className={
                        u.source === "microphone" ? "text-moss" : "text-ink-2"
                      }
                    >
                      {u.source === "microphone" ? (
                        <Mic size={15} />
                      ) : (
                        <Monitor size={15} />
                      )}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 text-xs">
                        <button
                          className="text-start font-semibold max-w-64 truncate hover:underline"
                          title={t("rename")}
                          onClick={() => {
                            setSpeaker(u.speaker_id);
                            setDraft(u.speaker_name);
                          }}
                        >
                          {u.speaker_name}
                        </button>
                        <span className="text-ink-3 font-mono">
                          {clock(u.start_ms)}
                        </span>
                      </div>
                      <p className="text-sm leading-relaxed break-words">
                        {u.text}
                      </p>
                    </div>
                  </section>
                ))}
              </>
            )}
            {tab === "hints" && (
              <>
                {!hints.length && (
                  <p className="text-sm text-ink-2">{t("noHints")}</p>
                )}
                {hints.map((r) => (
                  <article
                    key={r.id}
                    className={
                      "rounded-xl p-3 border text-sm space-y-2 " +
                      (r.status === "error"
                        ? "border-error text-error"
                        : "border-line bg-wash/50")
                    }
                  >
                    <header className="text-xs text-ink-2 flex gap-1 items-start flex-wrap">
                      <strong>{r.stepName}</strong> · {r.scenarioName} ·{" "}
                      {clock(r.startMs)}
                      {r.replay && <RotateCcw size={12} />}
                      {focusMeeting !== null &&
                        !r.replay &&
                        r.status === "ok" &&
                        splitHint(r).length === 1 && (
                          <PinHint
                            pin={cards.pins.some((p) => p.id === r.id)}
                            onClick={() =>
                              setCards((prev) => updateCards(prev, "pin", r))
                            }
                          />
                        )}
                      <button
                        title={t("copy")}
                        className="ms-auto"
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(r.text)
                            .catch(report)
                        }
                      >
                        <Copy size={14} />
                      </button>
                    </header>
                    {focusMeeting !== null &&
                    !r.replay &&
                    r.status === "ok" &&
                    splitHint(r).length > 1 ? (
                      splitHint(r).map((part) => (
                        <div className="flex gap-2 items-start" key={part.id}>
                          <p className="whitespace-pre-wrap break-words flex-1">
                            {part.text}
                          </p>
                          <PinHint
                            pin={cards.pins.some((p) => p.id === part.id)}
                            onClick={() =>
                              setCards((prev) => updateCards(prev, "pin", part))
                            }
                          />
                        </div>
                      ))
                    ) : (
                      <p className="whitespace-pre-wrap break-words">
                        {r.text}
                      </p>
                    )}
                    <details className="text-ink-2 text-xs">
                      <summary className="cursor-pointer">
                        {t("sourceQuote")} · {r.speaker}
                      </summary>
                      <p className="mt-2 break-words">{r.original}</p>
                      {r.original !== r.normalized && (
                        <p className="mt-1 break-words">
                          {t("withTerms")} · {r.normalized}
                        </p>
                      )}
                    </details>
                  </article>
                ))}
              </>
            )}
            {tab === "notes" && (
              <>
                <NotesView meeting={active} />
                {recording && !history && (
                  <SummaryFocus key={active.id} meetingId={active.id} />
                )}
              </>
            )}
          </div>
          {speaker && (
            <form
              className="flex gap-2 items-center"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  setActive(
                    unwrap(
                      await commands.renameMeetingSpeaker(
                        active.id,
                        speaker,
                        draft.trim(),
                      ),
                    ),
                  );
                  setSpeaker("");
                });
              }}
            >
              <input
                autoFocus
                aria-label={t("rename")}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <Button size="sm" disabled={pending || !draft.trim()}>
                {t("save")}
              </Button>
              <Button
                size="sm"
                type="button"
                variant="ghost"
                onClick={() => setSpeaker("")}
              >
                {t("cancel")}
              </Button>
            </form>
          )}
          {history && (
            <footer className="hm-archive-actions">
              {!live && (
                <div className="hm-archive-replay">
                  {modes}
                  {replayButton}
                </div>
              )}
              <div className="hm-archive-tools">
                {activity}
                {active && !recording && !processing && (
                  <>
                    {" "}
                    <Button
                      size="sm"
                      variant="danger-ghost"
                      title={t("drop")}
                      onClick={handleDelete}
                      disabled={pending}
                    >
                      <Trash2 size={15} />
                      {confirm && t("sure")}
                    </Button>
                    {confirm && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setConfirm(false)}
                      >
                        {t("cancel")}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </footer>
          )}
        </>
      )}
    </div>
  );
}
