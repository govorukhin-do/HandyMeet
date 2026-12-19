import {
  useEffect,
  forwardRef,
  useState,
  useRef,
  useImperativeHandle,
} from "react";
import { StepMap } from "./StepMap";
import { SummaryFocus } from "./SummaryFocus";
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
  History,
  Lightbulb,
  ListChecks,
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

type Page = "list" | "hints" | "dictionary" | "steps" | "notes";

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

export type ScenarioEditorHandle = { open: (id?: string) => boolean };
type EditorProps = { openHistory?: () => void; openMeeting?: () => void };
export const ScenarioEditor = forwardRef<ScenarioEditorHandle, EditorProps>(
  function ScenarioEditor({ openHistory, openMeeting }, ref) {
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
    const {
      scenarios,
      activeIds,
      dictionary,
      exampleContext = "",
      exampleScenarioId = "",
    } = useFlows();
    const [project, setProject] = useState(exampleContext);
    const [exampleRoute, setExampleRoute] = useState(exampleScenarioId);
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
      setProject(exampleContext);
      setExampleRoute(exampleScenarioId);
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
    function changeExamples(context: string, scenarioId: string) {
      setProject(context);
      setExampleRoute(scenarioId);
      setDirty(context !== exampleContext || scenarioId !== exampleScenarioId);
      setSaved(false);
      setError("");
    }
    function save() {
      try {
        if (page === "hints") {
          flow.setExampleOptions(project.trim(), exampleRoute || undefined);
          setProject(project.trim());
        } else if (editTerms) flow.setDictionary(terms);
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
    const notesTitle = ru ? "Итоги и задачи" : "Summary and tasks";
    useImperativeHandle(ref, () => ({
      open(id) {
        const selected = scenarios.find((s) => s.id === id);
        let accepted = false;
        if (id === "terms")
          accepted = page === "hints" || editTerms || switchTo("hints");
        else if (id === "") accepted = page === "notes" || switchTo("notes");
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
          <section>
            <h2>{ru ? "После встречи" : "After the meeting"}</h2>
            <ScenarioRow
              label={notesTitle}
              icon={ListChecks}
              onClick={() => switchTo("notes")}
            />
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
    if (page === "hints" || page === "notes") {
      const exampleChoices = scenarios.filter((s) => !isBuiltIn(s.id));
      const missingRoute =
        !!exampleRoute && !exampleChoices.some((s) => s.id === exampleRoute);
      return (
        <div className="hm hm-editor hm-scenario-detail">
          {heading(page === "hints" ? hintsTitle : notesTitle)}
          {page === "hints" ? (
            <>
              <details className="hm-examples">
                <summary>
                  {ru ? "Примеры по запросу" : "Examples on demand"}
                </summary>
                <div className="hm-example-options">
                  <p>
                    {ru
                      ? "Нажмите «Рассказать подробнее» на карточке. Помощник или выбранный сценарий получит только термин и описание проекта."
                      : "Choose “Tell me more” on a card. The assistant or selected scenario receives only the term and your project description."}
                  </p>
                  <label>
                    {ru
                      ? "О проекте (необязательно)"
                      : "About your project (optional)"}
                    <textarea
                      rows={3}
                      maxLength={1500}
                      value={project}
                      placeholder={
                        ru
                          ? "Мы делаем сервис доставки книг. Примеры лучше давать на заказах и возвратах."
                          : "We deliver books. Use orders and returns as examples."
                      }
                      onChange={(e) =>
                        changeExamples(e.currentTarget.value, exampleRoute)
                      }
                    />
                  </label>
                  <label>
                    {ru ? "Кто объясняет" : "Explain using"}
                    <select
                      value={exampleRoute}
                      onChange={(e) =>
                        changeExamples(project, e.currentTarget.value)
                      }
                    >
                      <option value="">
                        {ru ? "Помощник встречи" : "Meeting assistant"}
                      </option>
                      {missingRoute && (
                        <option value={exampleRoute} disabled>
                          {ru ? "Сценарий удалён" : "Scenario deleted"}
                        </option>
                      )}
                      {exampleChoices.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>
                    {ru
                      ? "Настройка действует для всех встреч. Расшифровка и файлы проекта к запросу не добавляются."
                      : "Applies across meetings. The request excludes the transcript and project files."}
                    {exampleRoute &&
                      (ru
                        ? " В локальном режиме примеры через внешние адреса недоступны."
                        : "External endpoints are unavailable for examples in local mode.")}
                  </p>
                  <button
                    type="button"
                    className="hm-example-reset"
                    disabled={!project && !exampleRoute}
                    onClick={() => changeExamples("", "")}
                  >
                    {ru ? "Сбросить" : "Reset"}
                  </button>
                </div>
              </details>
              {missingRoute && (
                <div role="alert" className="hm-error">
                  {ru
                    ? "Сценарий удалён. Выберите, кто будет объяснять термины, в разделе «Примеры по запросу»."
                    : "Scenario deleted. Choose a new assistant or scenario under Examples on demand."}
                </div>
              )}
              <ScenarioRow
                label={types.glossary}
                icon={BookOpen}
                onClick={() => switchTo("dictionary")}
              />
            </>
          ) : (
            <>
              <SummaryFocus onDirty={setDirty} />
              {openHistory && (
                <ScenarioRow
                  label={ru ? "Открыть историю" : "Open history"}
                  icon={History}
                  onClick={() => {
                    if (switchTo("list")) {
                      returning.current = false;
                      openHistory();
                    }
                  }}
                />
              )}
            </>
          )}
          {copyButton && <div className="hm-template-copy">{copyButton}</div>}
          {error && (
            <div role="alert" className="hm-error">
              {error}
            </div>
          )}
          <button
            type="button"
            className="hm-scenario-done"
            disabled={page === "hints" && dirty && missingRoute}
            onClick={page === "hints" && dirty ? save : back}
          >
            <Check size={20} aria-hidden />{" "}
            {page === "hints" && dirty ? t("save") : ru ? "Готово" : "Done"}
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
