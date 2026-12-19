import { useTranslation } from "react-i18next";
import {
  Check,
  Lightbulb,
  MessagesSquare,
  Settings,
  Workflow,
} from "lucide-react";
import { useFlows } from "../../flows";
import "./mode-picker.css";

export function ModePicker({
  select,
  report,
  onConfigure,
}: {
  select: (ids: string[]) => void;
  report: (error: unknown) => void;
  onConfigure: (id: string) => void;
}) {
  const ru = useTranslation().i18n.language.startsWith("ru");
  const { scenarios, activeIds } = useFlows();
  function apply(ids: string[]) {
    try {
      select(ids);
    } catch (error) {
      report(error);
    }
  }
  function configure(id: string, name: string) {
    const label =
      (ru ? "Настроить «" : "Configure “") + name + (ru ? "»" : "”");
    return (
      <button
        type="button"
        className="hm-mode-settings"
        data-configure={id}
        title={label}
        aria-label={label}
        onClick={() => onConfigure(id)}
      >
        <Settings size={19} aria-hidden />
      </button>
    );
  }
  return (
    <div className="hm-mode-list">
      <p className="hm-mode-summary">
        {ru
          ? "В итогах всегда будут основные идеи, договорённости и задачи."
          : "Every summary includes key ideas, agreements and tasks."}
      </p>
      <div className="hm-mode-actions">
        <span>
          {ru ? "Можно выбрать несколько" : "Choose multiple scenarios"}
        </span>
        <button
          type="button"
          data-reset-modes
          disabled={!activeIds.length}
          onClick={() => apply([])}
        >
          {ru ? "Сбросить" : "Clear all"}
        </button>
      </div>
      <div
        className="hm-mode-options"
        role="group"
        aria-label={ru ? "Сценарии встречи" : "Meeting scenarios"}
      >
        {scenarios.map(({ id, name }) => {
          const hint = id === "terms";
          const interview = id === "ajtb-interview";
          const Icon = hint ? Lightbulb : interview ? MessagesSquare : Workflow;
          const label = hint
            ? ru
              ? "Подсказки"
              : "Hints"
            : interview && name === "Интервью AJTBD" && !ru
              ? "AJTBD interview"
              : name;
          const on = activeIds.includes(id);
          return (
            <div key={id} className="hm-mode-row" data-active={on}>
              <button
                type="button"
                className="hm-mode"
                data-mode={id}
                aria-pressed={on}
                title={label}
                onClick={() =>
                  apply(
                    on
                      ? activeIds.filter((item) => item !== id)
                      : [...activeIds, id],
                  )
                }
              >
                <Icon size={22} aria-hidden />
                <span>{label}</span>
                <span className="hm-choice-dot" aria-hidden>
                  {on && <Check size={14} strokeWidth={3} />}
                </span>
              </button>
              {configure(id, label)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
