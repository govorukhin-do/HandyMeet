import {
  useEffect,
  useCallback,
  forwardRef,
  useState,
  useRef,
  useImperativeHandle,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { usePending } from "../../flows/usePending";
import { StepMap } from "./StepMap";
import { appendBranch, type BranchAction } from "./editor";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  Check,
  Copy,
  Plus,
  Trash2,
  ArrowLeft,
  BookOpen,
  ChevronRight,
  Lightbulb,
  MessagesSquare,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import {
  useFlows,
  flow,
  isBuiltIn,
  cloneScenario,
  type Step,
  type Scenario,
} from "../../flows";
import { moveToBranch, removeStep, needsExternal } from "./editor";
import { Button } from "../ui/Button";
import { assistantUrl } from "../../flows/interview";
import "./meeting.css";
import "./scenarios.css";

function createStep(name: string): Step {
  return {
    id: crypto.randomUUID(),
    name,
    kind: "llm",
    model: "gemma3:4b",
    url: assistantUrl,
    dependsOn: [],
    show: true,
  };
}

type Page = "list" | "hints" | "dictionary" | "steps";

function ScenarioRow({
  label,
  icon: Icon,
  onClick,
  activeLabel,
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  activeLabel?: string;
}) {
  return (
    <button type="button" className="hm-scenario-row" onClick={onClick}>
      <Icon size={22} aria-hidden />
      <span>{label}</span>
      {activeLabel && (
        <Check
          className="hm-scenario-active"
          size={18}
          aria-label={activeLabel}
        />
      )}
      <ChevronRight size={18} aria-hidden />
    </button>
  );
}

type ProjectFolder = {
  path: string;
  enabled: boolean;
  rules: boolean;
  skills: number;
};
type ProjectAction = "get" | "choose" | "enable" | "disable" | "clear";

function ExampleProject({ ru }: { ru: boolean }) {
  const [folder, setFolder] = useState<ProjectFolder | null>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const pending = usePending(busy);
  const seq = useRef(0);
  const request = useCallback(async (action: ProjectAction) => {
    const id = ++seq.current;
    setBusy(true);
    setError("");
    try {
      const result = await invoke<ProjectFolder | null>("example_project", {
        action,
      });
      if (id === seq.current) setFolder(result);
    } catch (e) {
      if (id === seq.current) setError(String(e));
    } finally {
      if (id === seq.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    void request("get");
    return () => {
      seq.current++;
    };
  }, [request]);
  const enabled = folder?.enabled ?? false;
  const name = folder?.path.split(/[\\/]/).filter(Boolean).pop();
  return (
    <section className="hm-examples" aria-busy={busy}>
      <div className="hm-example-heading">
        <h3>{ru ? "Примеры" : "Examples"}</h3>
        {pending && <span role="status">{ru ? "Загрузка…" : "Loading…"}</span>}
      </div>
      <div
        className="hm-example-toggle"
        role="group"
        aria-label={ru ? "Примеры" : "Examples"}
      >
        <button
          type="button"
          disabled={busy}
          aria-pressed={folder !== undefined && !enabled}
          onClick={() => {
            if (enabled || folder === undefined) void request("disable");
          }}
        >
          {ru ? "Без проекта" : "General"}
        </button>
        <button
          type="button"
          disabled={busy}
          aria-pressed={enabled}
          onClick={() => {
            if (!enabled) void request(folder ? "enable" : "choose");
          }}
        >
          {ru ? "Из проекта" : "From project"}
        </button>
      </div>
      <p>
        {ru
          ? "Правила и навыки для примера получит Codex или локальная модель Qwen / Gemma."
          : "Project examples use rules and skills in Codex or a local model (Qwen / Gemma)."}
      </p>
      {(folder || (folder === undefined && error)) && (
        <div className="hm-example-folder">
          {folder && (
            <div>
              <strong title={folder.path}>{name || folder.path}</strong>
              {enabled && (
                <small>
                  {folder.rules
                    ? ru
                      ? "Правила есть"
                      : "Rules found"
                    : ru
                      ? "Нет правил"
                      : "No rules"}{" "}
                  · {ru ? "Навыков" : "Skills"} {folder.skills}
                </small>
              )}
            </div>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void request("choose")}
          >
            {ru ? "Сменить" : "Change"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void request("clear")}
          >
            {ru ? "Отвязать" : "Unlink"}
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="hm-error">
          {error}
        </div>
      )}
    </section>
  );
}

export type ScenarioEditorHandle = { open: (id?: string) => boolean };
type EditorProps = { openMeeting?: () => void };
export const ScenarioEditor = forwardRef<ScenarioEditorHandle, EditorProps>(
  function ScenarioEditor({ openMeeting }, ref) {
    const returning = useRef(false);
    const [opened, setOpened] = useState<number | null>(null);
    const [collapsed, setCollapsed] = useState(false);
    const [adding, setAdding] = useState(false);
    const editingStep = opened !== null && !collapsed;
    const selectedNode = useRef<HTMLDivElement>(null);
    const form = useRef<HTMLElement>(null);
    useEffect(() => {
      if (adding)
        selectedNode.current
          ?.querySelector<HTMLButtonElement>(".hm-step-actions button")
          ?.focus();
    }, [adding]);
    useEffect(() => {
      if (editingStep) form.current?.querySelector("input")?.focus();
      else if (opened !== null)
        selectedNode.current
          ?.querySelector<HTMLButtonElement>('.hm-node[aria-pressed="true"]')
          ?.focus();
    }, [opened, editingStep]);
    const { t, i18n } = useTranslation(undefined, { keyPrefix: "meet" });
    const ru = i18n.language.startsWith("ru");
    const { scenarios, activeIds, dictionary } = useFlows();
    const [page, setPage] = useState<Page>("list");
    const editTerms = page === "dictionary";
    const [draft, setDraft] = useState<Scenario>();
    const [terms, setTerms] = useState(dictionary);
    const [error, setError] = useState("");
    const [saved, setSaved] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const types = {
      llm: t("llm"),
      webhook: ru ? "Программа по HTTP" : t("webhook"),
      combine: t("combine"),
      glossary: t("glossary"),
    };
    function modify(s: Scenario) {
      setDraft(s);
      setDirty(true);
      setSaved(false);
      setConfirmDelete(false);
    }
    function switchTo(nextPage: Page, next?: Scenario) {
      if (dirty && !window.confirm(t("discard"))) return false;
      setOpened(null);
      setAdding(false);
      setError("");
      setSaved(false);
      setDirty(false);
      setConfirmDelete(false);
      setPage(nextPage);
      setTerms(dictionary);
      setDraft(next);
      return true;
    }
    function change(index: number, values: Partial<Step>) {
      if (!draft) return;
      modify({
        ...draft,
        steps: draft.steps.map((step, i) =>
          i === index ? { ...step, ...values } : step,
        ),
      });
    }
    function save() {
      try {
        if (editTerms) flow.setDictionary(terms);
        else if (draft) flow.save(draft);
        else return;
        setError("");
        setSaved(true);
        setDirty(false);
      } catch (e) {
        setError(String(e));
      }
    }
    function remove() {
      if (!draft) return;
      if (!confirmDelete) {
        setConfirmDelete(true);
        return;
      }
      try {
        flow.remove(draft.id);
        setDirty(false);
        setDraft(undefined);
        setPage("list");
        if (returning.current) openMeeting?.();
        returning.current = false;
        setSaved(false);
        setConfirmDelete(false);
        setError("");
      } catch (e) {
        setError(String(e));
      }
    }
    const exists = scenarios.some((s) => s.id === draft?.id);
    const add = () => {
      return switchTo("steps", {
        id: crypto.randomUUID(),
        name: t("newScenario"),
        source: "system",
        contextSeconds: 30,
        steps: [createStep(types.llm)],
      });
    };
    const hintsTitle = ru ? "Подсказки" : "Hints";
    useImperativeHandle(ref, () => ({
      open(id) {
        const selected = scenarios.find((s) => s.id === id);
        let accepted = false;
        if (id === "terms")
          accepted = page === "hints" || editTerms || switchTo("hints");
        else if (id === undefined) accepted = add();
        else if (selected)
          accepted =
            (page === "steps" && draft?.id === id) ||
            switchTo("steps", selected);
        if (accepted) returning.current = true;
        return accepted;
      },
    }));
    function duplicate(source: Scenario) {
      const base = source.name + " · " + t("copySuffix");
      let name = base;
      for (let n = 2; scenarios.some((s) => s.name === name); n++)
        name = base + " " + n;
      const copy = cloneScenario(source, name, "short");
      if (switchTo("steps", copy)) modify(copy);
    }
    const back = () => {
      if (editingStep) {
        setCollapsed(true);
        return;
      }
      if (adding) {
        setAdding(false);
        return;
      }
      if (editTerms) {
        switchTo("hints");
        return;
      }
      if (!switchTo("list")) return;
      if (returning.current) openMeeting?.();
      returning.current = false;
    };
    const selectStep = (i: number) => {
      setAdding(false);
      setOpened(i);
      setCollapsed(false);
      setConfirmDelete(false);
    };
    const addStep = (action: BranchAction) => {
      if (!draft) return;
      const name = action === "join" ? types.combine : types.llm;
      const next = appendBranch(draft, opened ?? 0, action, createStep(name));
      modify(next);
      selectStep(next.steps.length - 1);
    };
    const heading = (title: string) => (
      <header className="hm-scenario-heading">
        <button type="button" aria-label={ru ? "Назад" : "Back"} onClick={back}>
          <ArrowLeft size={22} aria-hidden />
        </button>
        <h2>{title}</h2>
      </header>
    );

    if (page === "list") {
      return (
        <div className="hm hm-editor hm-scenario-list hm-root-list">
          <section>
            <header className="hm-root-heading">
              <h1 className="hm-root-title">
                {ru ? "Во время встречи" : "During the meeting"}
              </h1>
            </header>
            {scenarios.map((scenario) => {
              const hints = scenario.id === "terms";
              const interview = scenario.id === "ajtb-interview";
              return (
                <ScenarioRow
                  key={scenario.id}
                  icon={
                    hints ? Lightbulb : interview ? MessagesSquare : Workflow
                  }
                  label={hints ? hintsTitle : scenario.name}
                  activeLabel={
                    activeIds.includes(scenario.id) ? t("active") : undefined
                  }
                  onClick={() =>
                    hints ? switchTo("hints") : switchTo("steps", scenario)
                  }
                />
              );
            })}
          </section>
          <button type="button" className="hm-scenario-new" onClick={add}>
            <Plus size={20} aria-hidden />
            {t("newScenario")}
          </button>
        </div>
      );
    }

    const template =
      page === "hints"
        ? scenarios.find((s) => s.id === "terms")
        : page === "steps" && draft && isBuiltIn(draft.id)
          ? draft
          : undefined;
    const copyButton = template && (
      <button
        type="button"
        className="hm-scenario-new"
        onClick={() => duplicate(template)}
      >
        <Copy size={19} aria-hidden />
        {t("duplicate")}
      </button>
    );
    if (template && page === "steps") {
      return (
        <div className="hm hm-editor hm-scenario-detail">
          {heading(template.name)}
          <p>
            {ru
              ? "Встроенный сценарий. Чтобы изменить его, создайте копию."
              : "Built-in scenario. Create a copy to edit it."}
          </p>
          <StepMap scenario={template} selected={0} ru={ru} types={types} />
          <details className="hm-step-more">
            <summary>{t("prompt")}</summary>
            <p className="whitespace-pre-line select-text">
              {template.steps[0].prompt}
            </p>
          </details>
          {copyButton}
        </div>
      );
    }
    if (page === "hints") {
      return (
        <div className="hm hm-editor hm-scenario-detail">
          {heading(hintsTitle)}
          <ExampleProject ru={ru} />
          <ScenarioRow
            label={types.glossary}
            icon={BookOpen}
            onClick={() => switchTo("dictionary")}
          />
          {copyButton && <div className="hm-template-copy">{copyButton}</div>}
          {error && (
            <div role="alert" className="hm-error">
              {error}
            </div>
          )}
          <button type="button" className="hm-scenario-done" onClick={back}>
            <Check size={20} aria-hidden /> {ru ? "Готово" : "Done"}
          </button>
        </div>
      );
    }

    return (
      <div className="hm hm-editor flex flex-col gap-2 w-full min-h-0 h-full">
        {heading(
          editTerms
            ? types.glossary
            : editingStep
              ? (ru ? "Шаг " : "Step ") + (opened + 1)
              : draft?.name || t("newScenario"),
        )}
        <div
          className="hm-fields flex-1 overflow-y-auto space-y-3 pe-1"
          key={
            editTerms
              ? "dict"
              : draft?.id + (editingStep ? "-" + opened : "-overview")
          }
        >
          {editTerms ? (
            <div className="space-y-2">
              <p className="text-sm">{t("glossaryHelp")}</p>
              <code className="block text-xs bg-wash rounded-lg p-2 select-text">
                {t("glossaryExample")}
              </code>
              <textarea
                rows={14}
                aria-label={types.glossary}
                value={terms}
                onChange={(e) => {
                  setTerms(e.target.value);
                  setDirty(true);
                  setSaved(false);
                }}
                spellCheck={false}
              />
            </div>
          ) : (
            draft && (
              <>
                {!editingStep && !adding && (
                  <div className="grid grid-cols-2 gap-2">
                    <label className="col-span-2">
                      {t("name")}
                      <input
                        value={draft.name}
                        onChange={(e) =>
                          modify({ ...draft, name: e.target.value })
                        }
                      />
                    </label>
                    <details className="col-span-2 hm-step-more">
                      <summary>
                        {ru ? "Источник и контекст" : "Source and context"}
                      </summary>
                      <div className="grid grid-cols-2 gap-2 mt-2">
                        <label>
                          {t("source")}
                          <select
                            value={draft.source}
                            onChange={(e) =>
                              modify({
                                ...draft,
                                source: e.target.value as Scenario["source"],
                              })
                            }
                          >
                            <option value="system">{t("others")}</option>
                            <option value="microphone">{t("me")}</option>
                            <option value="both">{t("all")}</option>
                          </select>
                        </label>
                        <label>
                          {t("context")}
                          <input
                            type="number"
                            min={0}
                            max={3600}
                            value={draft.contextSeconds ?? 0}
                            onChange={(e) =>
                              modify({
                                ...draft,
                                contextSeconds: Number(e.target.value),
                              })
                            }
                          />
                        </label>
                      </div>
                    </details>
                    <details className="col-span-2 hm-step-more hm-scenario-summary">
                      <summary>
                        {ru ? "Дополнить итоги" : "Add to the summary"}
                      </summary>
                      <label>
                        {ru
                          ? "Что ещё отметить в этом сценарии?"
                          : "What else should this scenario highlight?"}
                        <textarea
                          rows={3}
                          maxLength={400}
                          value={draft.summaryFocus ?? ""}
                          placeholder={
                            ru
                              ? "Например, почему клиент выбрал наш продукт"
                              : "For example, why the customer chose our product"
                          }
                          onChange={(e) =>
                            modify({
                              ...draft,
                              summaryFocus: e.currentTarget.value || undefined,
                            })
                          }
                        />
                      </label>
                    </details>
                  </div>
                )}
                {!editingStep && (
                  <div ref={selectedNode} className="hm-overview">
                    <h3>
                      {adding
                        ? ru
                          ? "Как подключить шаг?"
                          : "How should it connect?"
                        : ru
                          ? "Схема сценария"
                          : "Scenario flow"}
                    </h3>
                    <StepMap
                      scenario={draft}
                      selected={opened ?? 0}
                      select={
                        adding
                          ? (index) => {
                              setOpened(index);
                              setCollapsed(true);
                            }
                          : selectStep
                      }
                      add={adding ? addStep : undefined}
                      ru={ru}
                      types={types}
                    />
                    {adding ? (
                      <button
                        className="hm-guide"
                        type="button"
                        onClick={() => setAdding(false)}
                      >
                        {ru ? "Отмена" : "Cancel"}
                      </button>
                    ) : !exists &&
                      opened === null &&
                      draft.steps.length === 1 ? (
                      <button
                        type="button"
                        className="hm-guide"
                        onClick={() => selectStep(0)}
                      >
                        {ru ? "Настроить шаг 1" : "Configure step 1"}
                        <ArrowRight size={18} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="hm-guide"
                        disabled={draft.steps.length >= 32}
                        onClick={() => setAdding(true)}
                      >
                        <Plus size={18} />
                        {ru ? "Добавить шаг" : "Add step"}
                      </button>
                    )}
                  </div>
                )}
                {editingStep && (
                  <details className="hm-step-more">
                    <summary>{ru ? "Схема сценария" : "Scenario flow"}</summary>
                    <StepMap
                      scenario={draft}
                      selected={opened}
                      select={selectStep}
                      ru={ru}
                      types={types}
                    />
                  </details>
                )}
                {draft.steps.map((step, i) => {
                  if (collapsed || opened !== i) return null;
                  const remote = step.kind === "webhook" || step.kind === "llm";
                  const managed =
                    step.kind === "llm" && step.url === assistantUrl;
                  return (
                    <section
                      key={step.id}
                      className="border border-line rounded-xl p-2 space-y-2 hm-step-form"
                      ref={form}
                    >
                      <div className="hm-step-heading flex gap-2 items-center">
                        <span className="rounded-full grid place-items-center shrink-0 w-6 h-6 bg-logo-primary/25 text-sm font-bold">
                          {i + 1}
                        </span>
                        <input
                          aria-label={t("stepName")}
                          value={step.name}
                          onChange={(e) => change(i, { name: e.target.value })}
                        />
                        <select
                          className="max-w-[43%]"
                          aria-label={t("handler")}
                          value={step.kind}
                          onChange={(e) => {
                            const kind = e.target.value as Step["kind"];
                            change(i, {
                              kind,
                              ...(kind === "llm"
                                ? { model: step.model || "gemma3:4b" }
                                : {}),
                              allowExternal: false,
                              url: kind === "llm" ? assistantUrl : "",
                              name:
                                step.name === types[step.kind]
                                  ? types[kind]
                                  : step.name,
                            });
                          }}
                        >
                          {Object.entries(types).map(([id, name]) => (
                            <option key={id} value={id}>
                              {name}
                            </option>
                          ))}
                        </select>
                        <Button
                          size="sm"
                          variant="danger-ghost"
                          title={t("dropStep")}
                          disabled={draft.steps.length === 1}
                          onClick={() => {
                            modify(removeStep(draft, step.id));
                            setOpened(null);
                          }}
                        >
                          <Trash2 size={15} />
                        </Button>
                      </div>
                      {i > 0 && (
                        <details className="hm-step-more">
                          <summary>
                            {ru ? "Изменить вход шага" : "Change input"}
                          </summary>
                          <div className="flex flex-wrap gap-1 items-center text-xs mt-2">
                            <ArrowRight size={14} />
                            <span>{t("input")}</span>
                            <button
                              className="hm-chip"
                              aria-pressed={!step.dependsOn.length}
                              onClick={() => change(i, { dependsOn: [] })}
                            >
                              {t("utterance")}
                            </button>
                            {draft.steps.slice(0, i).map((prev, k) => (
                              <button
                                className="hm-chip"
                                aria-pressed={step.dependsOn.includes(prev.id)}
                                key={prev.id}
                                onClick={() =>
                                  modify(moveToBranch(draft, i, prev.id))
                                }
                              >
                                {k + 1}. {prev.name}
                              </button>
                            ))}
                          </div>
                        </details>
                      )}
                      {step.hintStyle && managed && !step.dependsOn.length && (
                        <p className="text-sm text-ink-2">
                          {ru
                            ? "Если в словаре нет ответа, помощник получит эту инструкцию."
                            : "The assistant uses this instruction when the dictionary has no match."}
                        </p>
                      )}
                      {step.kind === "llm" && (
                        <label className="col-span-2">
                          {t("prompt")}
                          <textarea
                            rows={4}
                            value={step.prompt ?? ""}
                            onChange={(e) =>
                              change(i, { prompt: e.target.value })
                            }
                          />
                        </label>
                      )}
                      {remote && (
                        <details
                          className="hm-step-more"
                          key={step.kind}
                          open={!managed || undefined}
                        >
                          <summary>
                            {ru
                              ? "Подключение и время ожидания"
                              : "Connection and timeout"}
                          </summary>
                          <div className="grid grid-cols-2 gap-2">
                            {step.kind === "llm" && (
                              <label className="hm-check col-span-2">
                                <input
                                  type="checkbox"
                                  checked={managed}
                                  onChange={(e) =>
                                    change(i, {
                                      url: e.target.checked
                                        ? assistantUrl
                                        : "http://127.0.0.1:12468/v1",
                                      allowExternal: false,
                                      model: "gemma3:4b",
                                    })
                                  }
                                />
                                {i18n.language.startsWith("ru")
                                  ? "Использовать помощника этой встречи"
                                  : "Use this meeting’s assistant"}
                              </label>
                            )}
                            {!managed && (
                              <label className="col-span-2">
                                {step.kind === "llm" ? t("api") : t("post")}
                                <input
                                  type="url"
                                  value={step.url ?? ""}
                                  spellCheck={false}
                                  onChange={(e) =>
                                    change(i, {
                                      url: e.target.value,
                                      allowExternal: false,
                                    })
                                  }
                                />
                              </label>
                            )}
                            {step.kind === "llm" && !managed && (
                              <label>
                                {t("model")}
                                <input
                                  value={step.model ?? ""}
                                  onChange={(e) =>
                                    change(i, { model: e.target.value })
                                  }
                                  placeholder="gemma3:4b"
                                />
                              </label>
                            )}
                            <label>
                              {t("timeout")}
                              <input
                                type="number"
                                min={1}
                                max={120}
                                value={
                                  (step.timeoutMs ??
                                    (step.kind === "webhook" ? 10000 : 30000)) /
                                  1000
                                }
                                onChange={(e) =>
                                  change(i, {
                                    timeoutMs: Number(e.target.value) * 1000,
                                  })
                                }
                              />
                            </label>
                            {!managed && (
                              <label className="col-span-2 hm-check">
                                <input
                                  type="checkbox"
                                  checked={!!step.allowExternal}
                                  onChange={(e) =>
                                    change(i, {
                                      allowExternal: e.target.checked,
                                    })
                                  }
                                />
                                {t("allow")}
                              </label>
                            )}
                          </div>
                        </details>
                      )}
                      <label className="hm-check">
                        <input
                          type="checkbox"
                          checked={step.show !== false}
                          onChange={(e) =>
                            change(i, { show: e.target.checked })
                          }
                        />
                        {t("showResult")}
                      </label>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setCollapsed(true)}
                      >
                        {ru ? "К схеме" : "Back to flow"}
                      </Button>
                    </section>
                  );
                })}
              </>
            )
          )}
        </div>
        {error && (
          <div role="alert" className="hm-error">
            {error}
          </div>
        )}
        <footer className="flex items-center gap-2 flex-wrap">
          {!editTerms && !editingStep && !adding && draft && exists && (
            <>
              <Button
                size="sm"
                variant="danger-ghost"
                onClick={remove}
                title={t("drop")}
              >
                <Trash2 size={15} />
                {confirmDelete && t("sure")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => duplicate(draft)}
                title={t("duplicate")}
              >
                <Copy size={15} />
              </Button>
            </>
          )}
          <span className="text-xs text-ink-2 flex-1">
            {saved
              ? t("saved")
              : dirty
                ? t("unsaved")
                : !editTerms && draft && needsExternal(draft)
                  ? t("external")
                  : ""}
          </span>
          <Button disabled={adding || (!editTerms && !draft)} onClick={save}>
            <Check size={15} />
            {t("save")}
          </Button>
        </footer>
      </div>
    );
  },
);
