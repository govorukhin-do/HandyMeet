import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LoaderCircle } from "lucide-react";
import { commands, type Result } from "@/bindings";
import { SettingContainer } from "../ui/SettingContainer";
import { Switch } from "../ui/Switch";
import { Input } from "../ui/Input";
import { refineKey } from "../../flows/recognition";
import { Dropdown } from "../ui/Dropdown";

function unwrap<T>(value: Result<T, string>) {
  if (value.status === "error") throw Error(value.error);
  return value.data;
}

// Delay the visual indicator only. Results, errors and controls update immediately.
function useRequest() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);
  const since = useRef(0);
  const version = useRef(0);
  useEffect(
    () => () => {
      version.current++;
    },
    [],
  );
  useEffect(() => {
    if (pending === visible) return;
    const delay = pending ? 300 : Math.max(0, since.current + 300 - Date.now());
    const timer = window.setTimeout(() => {
      if (pending) since.current = Date.now();
      setVisible(pending);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [pending, visible]);

  async function run<T>(work: Promise<T>, commit: (value: T) => void) {
    const id = ++version.current;
    setPending(true);
    setError("");
    try {
      const value = await work;
      if (version.current === id) commit(value);
    } catch (e) {
      if (version.current === id)
        setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (version.current === id) setPending(false);
    }
  }
  return {
    run,
    pending,
    status: (
      <>
        {visible && (
          <LoaderCircle
            size={16}
            role="status"
            className="absolute -start-6 top-1/2 -translate-y-1/2 motion-safe:animate-spin"
          />
        )}
        {error && (
          <p role="alert" className="text-xs text-error max-w-52">
            {error}
          </p>
        )}
      </>
    ),
  };
}

export function MeetingAudioSource() {
  const ru = useTranslation().i18n.language.startsWith("ru");
  const [device, setDevice] = useState("");
  const [devices, setDevices] = useState<string[]>([]);
  const request = useRequest();
  const list = async () =>
    unwrap(await commands.listSystemAudioDevices()).map((d) => d.name);
  useEffect(() => {
    void request.run(
      Promise.all([invoke<string>("meeting_get_audio_device"), list()]),
      ([value, names]) => {
        setDevice(value);
        setDevices(names);
      },
    );
  }, []);
  const options = Array.from(
    new Set(["auto", ...devices, ...(device ? [device] : [])]),
  ).map((value) => ({
    value,
    label:
      value === "auto"
        ? ru
          ? "Авто · звук системы"
          : "Auto · system audio"
        : devices.includes(value)
          ? value
          : value + (ru ? " (недоступен)" : " (unavailable)"),
  }));
  return (
    <SettingContainer
      grouped
      title={ru ? "Звук собеседников" : "Meeting audio"}
      description={
        ru
          ? "Авто записывает звук с основного выхода Windows. Выбери другой источник, если используешь виртуальный кабель. Изменения действуют со следующей встречи."
          : "Auto records the default Windows output. Select a different source for a virtual cable. Applies to the next meeting."
      }
    >
      <Dropdown
        className="w-56"
        selectedValue={device}
        disabled={request.pending && !device}
        placeholder={ru ? "Выбрать источник" : "Select source"}
        options={options}
        onOpen={() => void request.run(list(), setDevices)}
        onSelect={(next) =>
          void request.run(
            invoke("meeting_set_audio_device", { device: next }),
            () => setDevice(next),
          )
        }
      />
      {request.status}
    </SettingContainer>
  );
}

function MyName() {
  const { t, i18n } = useTranslation();
  const [name, setName] = useState("");
  const [saved, setSaved] = useState("");
  const request = useRequest();
  function show(value: string) {
    setSaved(value);
    setName(value);
  }
  useEffect(() => {
    void request.run(commands.getMeetingYourName().then(unwrap), show);
  }, []);
  function save() {
    const next = name.trim() || t("meet.self");
    if (next === saved) return setName(saved);
    void request.run(commands.setMeetingYourName(next).then(unwrap), () =>
      show(next),
    );
  }
  return (
    <SettingContainer
      grouped
      title={t("meet.yourName")}
      description={
        i18n.language.startsWith("ru")
          ? "Это имя будет рядом с твоими репликами со следующей встречи."
          : "This name will label your words starting with the next meeting."
      }
    >
      <Input
        variant="compact"
        className="w-56"
        aria-label={t("meet.yourName")}
        value={name}
        disabled={request.pending}
        placeholder={t("meet.self")}
        onChange={(e) => setName(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing)
            e.currentTarget.blur();
          if (e.key === "Escape") setName(saved);
        }}
      />
      {request.status}
    </SettingContainer>
  );
}

function MeetingShortcuts() {
  const { i18n, t } = useTranslation();
  const title = i18n.language.startsWith("ru")
    ? "Горячие клавиши встреч"
    : "Meeting shortcuts";
  const [enabled, setEnabled] = useState(false);
  const request = useRequest();
  useEffect(() => {
    let alive = true;
    let changed = false;
    const subscription = listen<boolean>(
      "meeting-shortcuts-changed",
      ({ payload }) => {
        if (alive) {
          changed = true;
          setEnabled(payload);
        }
      },
    );
    void request.run(
      subscription.then(() => invoke<boolean | null>("meeting_get_shortcuts")),
      (value) => {
        if (!changed) setEnabled(value ?? false);
      },
    );
    return () => {
      alive = false;
      void subscription.then(
        (off) => off(),
        () => {},
      );
    };
  }, []);
  return (
    <SettingContainer grouped title={title} description={t("meet.shortcuts")}>
      <Switch
        ariaLabel={title}
        checked={enabled}
        disabled={request.pending}
        onChange={(next) =>
          void request.run(
            invoke("meeting_set_shortcuts", { enabled: next }),
            () => {},
          )
        }
      />
      {request.status}
    </SettingContainer>
  );
}

export function MeetingPreferences() {
  const ru = useTranslation().i18n.language.startsWith("ru");
  const [refine, setRefine] = useState(
    () => localStorage.getItem(refineKey) === "true",
  );
  const title = ru
    ? "Уточнять слова для итогов встречи"
    : "Refine split words for meeting notes";
  return (
    <>
      <MyName />
      <MeetingShortcuts />
      <SettingContainer
        grouped
        title={title}
        description={
          ru
            ? "Повторно проверять обрывы слов в длинных репликах на компьютере."
            : "Recheck split words in long turns on this device."
        }
      >
        <Switch
          ariaLabel={title}
          checked={refine}
          onChange={(value) => {
            localStorage.setItem(refineKey, String(value));
            setRefine(value);
          }}
        />
      </SettingContainer>
    </>
  );
}
