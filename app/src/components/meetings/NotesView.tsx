import { useTranslation } from "react-i18next";
import type { MeetingRecord } from "@/bindings";
import { ClipboardList, Lightbulb, Handshake } from "lucide-react";

function clock(ms: number) {
  const total = Math.floor(Math.max(0, ms) / 1000);
  return [Math.floor(total / 60), total % 60]
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
}
export function NotesView({ meeting }: { meeting: MeetingRecord }) {
  const { i18n } = useTranslation();
  const ru = i18n.language.startsWith("ru");
  const notes = meeting.notes;
  const agreements = [
    ...new Set([...(notes.agreements ?? []), ...(notes.decisions ?? [])]),
  ];
  const tasks = notes.tasks ?? [];
  const legacy = tasks.length ? [] : (notes.action_items ?? []);
  if (meeting.status !== "done")
    return (
      <p className="text-sm text-ink-2">
        {ru
          ? "После завершения здесь появятся основные идеи, договорённости и задачи."
          : "Ideas, agreements and tasks will appear after the meeting."}
      </p>
    );
  return (
    <div className="hm-notes space-y-4 text-sm select-text break-words">
      <section className="space-y-1.5">
        <h2 className="flex items-center gap-2 font-semibold">
          <Lightbulb size={16} className="text-moss" />
          {ru ? "Основные идеи" : "Key ideas"}
        </h2>
        {notes.summary?.trim() ? (
          <p className="whitespace-pre-wrap">{notes.summary}</p>
        ) : (
          <p className="text-ink-2 text-xs">
            {ru ? "Основных идей не найдено." : "No key ideas found."}
          </p>
        )}
        {notes.summary?.trim() && notes.method === "local" && (
          <p className="text-xs text-ink-2">
            {ru
              ? "Выдержки из разговора. Если модель уточнит итоги, они обновятся здесь."
              : "Extracts from the conversation. Model refinements will appear here."}
          </p>
        )}
      </section>
      <section className="space-y-1.5">
        <h2 className="flex items-center gap-2 font-semibold">
          <Handshake size={16} className="text-moss" />
          {ru ? "Договорённости" : "Agreements"}
        </h2>
        {agreements.length ? (
          <ul className="list-disc ps-4 space-y-1">
            {agreements.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-2 text-xs">
            {ru
              ? "Явных договорённостей не найдено."
              : "No explicit agreements found."}
          </p>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <ClipboardList size={16} className="text-moss" />
          {ru ? "Задачи" : "Tasks"} · {tasks.length + legacy.length}
        </h2>
        {tasks.map((task) => (
          <article
            className="rounded-lg bg-wash p-3 space-y-1.5"
            key={task.utterance_id}
          >
            <p className="font-medium">{task.text}</p>
            <p className="text-xs text-ink-2">
              {task.owner || (ru ? "Исполнитель не указан" : "Unassigned")} ·{" "}
              {task.deadline || (ru ? "Без срока" : "No deadline")}
            </p>
            <details>
              <summary className="cursor-pointer text-xs text-moss">
                {clock(task.start_ms)} · {task.speaker} ·{" "}
                {ru ? "Контекст" : "Context"}
              </summary>
              <p className="text-xs whitespace-pre-wrap mt-2 leading-relaxed">
                {task.context}
              </p>
            </details>
          </article>
        ))}
        {legacy.map((item, i) => (
          <p key={i}>{item}</p>
        ))}
        {!tasks.length && !legacy.length && (
          <p className="text-ink-2 text-xs">
            {ru
              ? "Подтверждённых задач не найдено."
              : "No confirmed tasks found."}
          </p>
        )}
      </section>
      {notes.summary_focus?.trim() && (
        <section className="space-y-1.5">
          <h2 className="font-semibold">
            {ru ? "Дополнительно" : "Additional notes"}
          </h2>
          <p className="whitespace-pre-wrap text-ink-2">
            {notes.summary_focus}
          </p>
          {notes.extra_summary?.trim() ? (
            <p className="whitespace-pre-wrap">{notes.extra_summary}</p>
          ) : (
            <p className="text-xs text-ink-2">
              {ru ? "Ответа пока нет." : "No answer yet."}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
