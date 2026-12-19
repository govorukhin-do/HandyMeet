import { useEffect, useState, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Pause, Settings, X, AudioLines } from "lucide-react";
import { commands } from "@/bindings";
import { useFlowBridge, useFlows } from "../../flows";
import { MeetingsView } from "./MeetingsView";
import { ScenarioEditor, type ScenarioEditorHandle } from "./ScenarioEditor";
import "./panel.css";

function LiveHint() {
  const { results } = useFlows();
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState("");
  const [opened] = useState(Date.now);
  const latest = [...results]
    .reverse()
    .find(
      (row) =>
        row.at >= opened &&
        !row.replay &&
        row.visible &&
        (row.status === "ok" ||
          ((row.isHint || row.scenarioId === "terms") &&
            row.status === "error")) &&
        row.text.trim(),
    );
  useEffect(() => {
    if (!latest) return;
    const id = setTimeout(
      () => setDismissed(latest.id),
      Math.max(0, latest.at + 22000 - Date.now()),
    );
    return () => clearTimeout(id);
  }, [latest]);
  if (!latest || latest.id === dismissed || Date.now() - latest.at > 22000)
    return null;
  return (
    <aside className="hm-live" role="status">
      <div className="flex items-center gap-2">
        <strong
          className={
            latest.status === "error"
              ? "truncate flex-1 text-error"
              : "truncate flex-1 text-moss"
          }
        >
          {latest.status === "error" ? latest.scenarioName : latest.stepName}
        </strong>
        <button title={t("meet.close")} onClick={() => setDismissed(latest.id)}>
          <X size={15} />
        </button>
      </div>
      <p className="whitespace-pre-wrap break-words select-text">
        {latest.text}
      </p>
    </aside>
  );
}

export function MeetingPanel() {
  useFlowBridge();
  const { t, i18n } = useTranslation();
  const [page, setPage] = useState<"meeting" | "scenarios" | "history">(
    "meeting",
  );
  const editing = page === "scenarios";
  const editor = useRef<ScenarioEditorHandle>(null);
  const [origin, setOrigin] = useState<"history" | "meeting">("meeting");
  const history = page === "history" || (editing && origin === "history");
  function editScenario(id?: string) {
    if (!editor.current?.open(id)) return;
    setOrigin(history ? "history" : "meeting");
    setPage("scenarios");
  }
  const [status, setStatus] = useState<"idle" | "recording" | "paused">("idle");
  const openHistory = useCallback(() => setPage("history"), []);
  const openMeeting = useCallback(() => setPage("meeting"), []);
  const [quick, setQuick] = useState(false);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    if (!compact) return;
    function back(event: KeyboardEvent) {
      if (document.querySelector(".hm-turn-detail[open]")) return;
      if (event.key === "Escape" && !event.isComposing && !event.repeat) {
        event.preventDefault();
        event.stopPropagation();
        setCompact(false);
      }
    }
    window.addEventListener("keydown", back, true);
    return () => window.removeEventListener("keydown", back, true);
  }, [compact]);
  const [failure, setFailure] = useState("");
  const panel = getCurrentWindow();
  const ru = i18n.language.startsWith("ru");
  const hide = () => void panel.hide().catch((e) => setFailure(String(e)));
  const reveal = () => {
    openMeeting();
    void panel
      .unminimize()
      .then(() => panel.show())
      .then(() => panel.setFocus())
      .catch((e) => setFailure(String(e)));
  };
  const settings = () =>
    void commands
      .showMainWindowCommand()
      .then((result) => {
        if (result.status === "error") setFailure(result.error);
      })
      .catch((e) => setFailure(String(e)));
  return (
    <main
      className={
        quick
          ? "hm-panel hm-panel-quick"
          : compact
            ? "hm-panel hm-panel-focus"
            : "hm-panel"
      }
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          if (event.repeat) return;
          if (page !== "meeting") openMeeting();
          else hide();
        }
      }}
    >
      <header
        className="hm-panel-bar"
        hidden={compact || quick}
        data-tauri-drag-region
      >
        <div className="hm-grip" data-tauri-drag-region>
          <AudioLines size={25} aria-hidden />
        </div>
        <nav aria-label={ru ? "Разделы" : "Sections"}>
          <button
            aria-pressed={page === "meeting"}
            onClick={openMeeting}
            data-status={status}
            aria-label={
              (ru ? "Встреча" : "Meeting") +
              (status === "recording"
                ? ru
                  ? ", идёт запись"
                  : ", recording"
                : status === "paused"
                  ? ru
                    ? ", на паузе"
                    : ", paused"
                  : "")
            }
          >
            <span className="hm-nav-caption">
              {status !== "idle" && (
                <span className="hm-nav-state" aria-hidden>
                  {status === "recording" ? (
                    <span className="hm-record-dot" />
                  ) : (
                    <Pause size={12} fill="currentColor" />
                  )}
                </span>
              )}
              {ru ? "Встреча" : "Meeting"}
            </span>
          </button>
          <button aria-pressed={editing} onClick={() => setPage("scenarios")}>
            {t("meet.scenarios")}
          </button>
          <button aria-pressed={page === "history"} onClick={openHistory}>
            {ru ? "История" : "History"}
          </button>
        </nav>
        <div className="hm-drag" data-tauri-drag-region />
        <button
          onClick={settings}
          title={ru ? "Настройки Handy" : "Handy settings"}
        >
          <Settings size={17} />
        </button>
        <button
          className="hm-minimize"
          title={ru ? "Свернуть" : "Minimize"}
          aria-label={ru ? "Свернуть" : "Minimize"}
          onClick={() =>
            void panel.minimize().catch((e) => setFailure(String(e)))
          }
        >
          <Minus size={18} aria-hidden />
        </button>
        <button
          onClick={hide}
          title={
            ru
              ? "Скрыть панель без остановки записи"
              : "Hide without stopping recording"
          }
        >
          <X size={18} />
        </button>
      </header>
      {failure && (
        <div className="hm-error" role="alert">
          {failure}
        </div>
      )}
      <div className="hm-page" hidden={editing}>
        <MeetingsView
          meetingPage={page === "meeting"}
          quick={quick}
          setQuick={setQuick}
          compact={compact}
          setCompact={setCompact}
          reveal={reveal}
          history={history}
          editScenario={editScenario}
          openHistory={openHistory}
          openMeeting={openMeeting}
          setStatus={setStatus}
        />
      </div>
      <div className="hm-page" hidden={!editing}>
        <ScenarioEditor
          ref={editor}
          openHistory={openHistory}
          openMeeting={origin === "history" ? openHistory : openMeeting}
        />
      </div>
      {!quick && !compact && page === "meeting" && status !== "idle" && (
        <LiveHint />
      )}
    </main>
  );
}
