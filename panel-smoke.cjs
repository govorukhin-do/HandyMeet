// Headless React smoke test. Provide jsdom via NODE_PATH. No Tauri process, hardware, or network.
const { JSDOM } = require("jsdom");
const assert = require("node:assert/strict");
const esbuild = require("./app/node_modules/esbuild");
const { window } = new JSDOM('<div id="root"></div>', {
  url: "http://localhost/",
});
Object.assign(globalThis, {
  window,
  document: window.document,
  localStorage: window.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const state = (globalThis.sim = {
  hidden: 0,
  starts: 0,
  ends: 0,
  journal: [],
  requests: [],
  waiting: [],
  reply() {
    this.waiting.shift()?.ok();
  },
  fail(error) {
    this.waiting.shift().fail(error);
  },
  listeners: new Set(),
});
(async () => {
  const result = await esbuild.build({
    absWorkingDir: require("node:path").join(__dirname, "app"),
    stdin: {
      contents: `
    export {MeetingPanel} from './src/components/meetings/MeetingPanel';
    export {act,createElement} from 'react';
    export {createRoot} from 'react-dom/client';
  `,
      resolveDir: require("node:path").join(__dirname, "app"),
    },
    jsx: "automatic",
    bundle: true,
    platform: "node",
    write: false,
    format: "cjs",
    loader: { ".css": "empty" },
    plugins: [
      {
        name: "simulate",
        setup(b) {
          b.onResolve(
            { filter: /^(@tauri-apps\/|@\/bindings|react-i18next)/ },
            (args) => ({ path: args.path, namespace: "fake" }),
          );
          b.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
            contents: `
      const sim=globalThis.sim;
      const t=k=>k;
      export const useTranslation=()=>({t,i18n:{language:'ru'}});
      export class PhysicalSize {constructor(width,height){Object.assign(this,{width,height})}}
      export const currentMonitor=async()=>null;
      export class LogicalSize {constructor(width,height){Object.assign(this,{width,height})}}
      export class PhysicalPosition {constructor(x,y){Object.assign(this,{x,y})}}
      sim.size=new LogicalSize(470,624);
      sim.position=new PhysicalPosition(1040,18);
      export const getCurrentWindow=()=>({
        hide:async()=>sim.hidden++,
        minimize:async()=>{sim.minimized=true; sim.notice("minimized");},
        isVisible:async()=>!sim.hidden, isMinimized:async()=>!!sim.minimized,
        isFocused:async()=>!!sim.focused, setFocus:async()=>{sim.focused=true;},
        setAlwaysOnTop:async value=>{sim.top=value},
        isMaximized:async()=>!!sim.max,
        maximize:async()=>{sim.max=true},unmaximize:async()=>{sim.max=false},
        innerSize:async()=>sim.size,outerPosition:async()=>sim.position,
        scaleFactor:async()=>1,
        setSizeConstraints:async limits=>{sim.limits=limits},
        setSize:async size=>{if(sim.refuseShrink && size.height===56)throw Error("resize blocked");sim.size=size},
        setPosition:async pos=>{sim.position=pos}
      });
      const ok=data=>({status:'ok',data});
      export const commands={
        listMeetings:async()=>ok([{id:7,status:'done',title:'Архивный пример',started_at:2000,ended_at:6000,utterance_count:1}]),getMeeting:async id=>ok({id,title:'Архивный пример',status:'done',speakers:[],utterances:[],notes:{summary:'Готово',tasks:[],agreements:[],decisions:[],action_items:[]}}), getActiveMeeting:async()=>{await new Promise(done=>sim.initialized=done);return ok(null)}, getMeetingYourName:async()=>ok('Me'),
        listSystemAudioDevices:async()=>ok([]),setMeetingYourName:async()=>ok(null),
        startMeeting:async(opts)=>{sim.cloud=opts.use_codex;sim.summaryMode=opts.summary_mode;sim.automatic=opts.automatic_codex;sim.startFocus=opts.summary_focus;sim.starts++;return ok({id:42,title:'Demo',notes:{},status:'recording',started_at:Date.now(),speakers:[],utterances:[]})},
        stopMeeting:async()=>{sim.ends++;return ok({id:42,status:"done",speakers:[],utterances:[],title:"Demo",notes:{summary:'Изменить план',agreements:['Согласовали поставку'],decisions:[],tasks:[{text:'Заказать коробки',context:'Для образцов',utterance_id:13,speaker:'Лена',owner:'Лена',deadline:'к среде',start_ms:1250}],action_items:[],method:'model'}})}
      };
      export const getCurrentWebviewWindow=()=>({listen});
      export const listen=async(name,cb)=>{
        if(name==="meeting-panel-action")sim.notice=action=>cb({payload:action});
        return ()=>{};
      };
      export const events={meetingUtteranceEvent:{listen:async h=>{sim.listeners.add(h);return ()=>sim.listeners.delete(h)}},meetingStateEvent:{listen:async cb=>{sim.stateEvent=cb;return ()=>{}}}};
      export async function invoke(method,args){
        if(method==='example_project')return null;
        if(method==='meeting_get_summary_focus'){if(args.meetingId!==42)throw Error('Wrong meeting');return sim.summaryFocus??sim.startFocus;}
        if(method==='meeting_set_summary_focus'){if(args.meetingId!==42)throw Error('Wrong meeting');sim.summaryFocus=args.focus;return;}
        if(method==='meeting_get_shortcuts')return false;
        if(method==='meeting_wake_panel'){sim.minimized=false;sim.wakes=(sim.wakes??0)+1;return;}
        if(method==='detect_terms'){sim.detectCount=(sim.detectCount??0)+1;return [];}
        if(method==='meeting_get_assistant')return sim.cloud;
        if(method==='meeting_set_assistant'){sim.automatic=args.automaticCodex;sim.audio=false;return sim.cloud=args.useCodex;}
        if(method==='meeting_audio_permission')return null;
        if(method==='meeting_recheck_audio'){sim.recheck=args;return "";}
        if(method==='meeting_set_control')return args;
        if(method==='flow_folder'){sim.folders=(sim.folders??0)+1;return;}
        if(method==='flow_cancel_request'){
          const n=sim.waiting.findIndex(row=>row.id===args.requestId);
          if(n>=0)sim.waiting.splice(n,1)[0].fail(Error("Cancelled"));
          return;
        }
        if(method==='flow_request'){
          sim.requests.push(args.body);
          if (sim.hold) await new Promise((ok,fail)=>sim.waiting.push({ok,fail,id:args.requestId}));
          return JSON.stringify({choices:[{message:{content:sim.answer??'[SKIP]'}}]});
        }
        if(method==='flow_append') sim.journal.push(args.entry);
        else if(method==='flow_read')return '';
        else throw Error(method);
      }
    `,
          }));
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function("module", "exports", "require", result.outputFiles[0].text)(
    mod,
    mod.exports,
    require,
  );
  const { MeetingPanel, createRoot, act, createElement } = mod.exports;
  const root = createRoot(document.querySelector("#root"));
  const turn = (fn) =>
    act(async () => {
      fn();
      await new Promise((r) => setTimeout(r, 8));
    });
  const originalTimeout = window.setTimeout.bind(window);
  const originalClear = window.clearTimeout.bind(window);
  let idle;
  let idCounter = -1000;
  window.setTimeout = (callback, delay, ...args) => {
    if (delay !== 180000) return originalTimeout(callback, delay, ...args);
    idle = { callback, id: --idCounter };
    return idle.id;
  };
  window.clearTimeout = (id) => {
    if (id === idle?.id) idle = undefined;
    else originalClear(id);
  };
  await turn(() => root.render(createElement(MeetingPanel)));
  assert.ok(
    !document.querySelector(".hm-start"),
    "До проверки текущей сессии запуск не показывается",
  );
  await turn(() => state.initialized());
  const btn = (name) => {
    const b = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.trim() === name,
    );
    assert.ok(b, name);
    return b;
  };
  const styles = document.createElement("style");
  styles.textContent = ["panel", "focus", "meeting", "scenarios", "mode-picker"]
    .map((name) =>
      require("node:fs").readFileSync(
        "./app/src/components/meetings/" + name + ".css",
        "utf8",
      ),
    )
    .join("\n");
  styles.textContent = styles.textContent
    .replaceAll("var(--color-moss)", "rgb(39, 120, 62)")
    .replaceAll("var(--color-error)", "rgb(220, 38, 38)");
  document.head.appendChild(styles);
  // Вкладка отражает запись даже при просмотре истории. До старта она нейтральна.
  const meetingTab = () => btn("Встреча");
  const nav = () => document.querySelector(".hm-panel-bar nav");
  const click = (sel) =>
    turn(() => {
      const el = document.querySelector(sel);
      assert.ok(el, sel);
      el.click();
    });
  const historyTab = () => btn("История");
  assert.equal(nav().querySelectorAll("button").length, 3);
  const navMetrics = () =>
    Array.from(nav().querySelectorAll("button"), (el) => {
      const c = window.getComputedStyle(el);
      return [c.width, c.height, c.fontWeight, c.padding];
    });
  const stable = navMetrics();
  assert.equal(
    window.getComputedStyle(nav()).display,
    "grid",
    "Вкладки занимают постоянные колонки",
  );
  assert.ok(window.getComputedStyle(nav()).gridTemplateColumns);
  assert.ok(
    !meetingTab().querySelector(".hm-nav-state"),
    "До записи индикатор не занимает место",
  );
  assert.ok(!nav().querySelector(".hm-record-dot"));
  assert.ok(
    !document.querySelector(".hm-meeting input, .hm-devices, .hm-history"),
  );
  assert.ok(
    !document
      .querySelector(".hm-meeting")
      .textContent.includes("Архивный пример"),
  );
  assert.equal(document.querySelectorAll(".hm-quick-start .hm-mode").length, 2);
  assert.equal(
    document.querySelector(".hm-quick-start h1").textContent,
    "Начать встречу со сценарием",
  );
  assert.ok(!document.querySelector(".hm-mode-summary"));
  const startButton = document.querySelector(".hm-start");
  assert.ok(
    startButton.parentElement.matches(".hm-start-screen"),
    "Запуск закреплён отдельно от списка",
  );
  assert.equal(
    startButton.previousElementSibling.classList.contains("hm-quick-start"),
    true,
  );
  assert.equal(
    window.getComputedStyle(startButton.previousElementSibling).overflowY,
    "auto",
  );
  assert.equal(window.getComputedStyle(startButton).flexShrink, "0");
  for (const tab of nav().querySelectorAll("button")) {
    const css = window.getComputedStyle(tab);
    assert.equal(parseFloat(css.borderRadius), 0);
    assert.equal(css.justifyContent, "center");
  }
  const metrics = (selector) =>
    [624, 440].map((height) => {
      const media = document.createElement("style");
      media.textContent = Array.from(styles.sheet.cssRules)
        .filter((r) => {
          const limit = (r.conditionText ?? r.media?.mediaText)?.match(
            /^\(max-height:\s*(\d+)px\)$/,
          );
          return limit && height <= Number(limit[1]);
        })
        .flatMap((r) => Array.from(r.cssRules, (x) => x.cssText))
        .join("\n");
      document.head.append(media);
      try {
        const root = document.querySelector(selector);
        const title = root.querySelector("h1");
        assert.ok(title, selector);
        const row = window.getComputedStyle(title.parentElement);
        const c = window.getComputedStyle(title);
        return [
          window.getComputedStyle(root).padding,
          row.height,
          row.margin,
          c.fontSize,
          c.fontWeight,
          c.margin,
          c.lineHeight,
          c.letterSpacing,
        ];
      } finally {
        media.remove();
      }
    });
  const expected = metrics(".hm-quick-start");
  assert.notEqual(expected[0][3], expected[1][3]);
  assert.deepEqual(metrics(".hm-scenario-list"), expected);
  await turn(() => historyTab().click());
  assert.deepEqual(metrics(".hm-history"), expected);
  assert.ok(!document.querySelector(".hm-meeting .hm-activity"));
  await click(".hm-history .hm-folder");
  assert.equal(state.folders, 1);
  assert.deepEqual(navMetrics(), stable);
  await click(".hm-history-row");
  if (!process.env.HANDYMEET_TEST_PLAIN) {
    const detail = document.querySelector(".hm-meeting");
    assert.ok(
      detail.firstElementChild.querySelector(".hm-history-back"),
      "Назад находится сверху",
    );
    assert.ok(detail.lastElementChild.matches(".hm-archive-actions"));
    for (const selector of [
      ".hm-folder",
      "[title=drop]",
      "[title=copy]",
      "[title=export]",
      ".hm-modes",
    ])
      assert.ok(detail.lastElementChild.querySelector(selector), selector);
    await click(".hm-history-back");
    assert.ok(document.querySelector(".hm-history-row"));
    await click(".hm-history-row");
  }
  assert.match(
    document.querySelector(".hm-meeting").textContent,
    /Архивный пример/,
  );
  await turn(() => meetingTab().click());
  assert.equal(document.querySelector("[data-configure=regular]"), null);
  assert.equal(document.querySelector("[data-summary-focus]"), null);
  await click("[data-configure=terms]");
  assert.match(
    document.querySelector(".hm-editor").textContent,
    /Без проекта.*Из проекта/,
  );
  await click(".hm-scenario-heading button");
  assert.equal(
    document.querySelector("[data-mode=terms]").getAttribute("aria-pressed"),
    "true",
  );
  if (process.env.HANDYMEET_TEST_COPY) {
    await click(".hm-mode[data-mode=terms]");
    await click("[data-configure=terms]");
    await click(".hm-template-copy button");
    assert.ok(document.querySelector(".hm-overview"));
    await click(".hm-editor footer button:last-child");
    await click(".hm-scenario-heading button");
    assert.equal(meetingTab().getAttribute("aria-pressed"), "true");
    const copy = document.querySelector(
      ".hm-mode[data-mode]:not([data-mode=terms],[data-mode=regular],[data-mode=ajtb-interview])",
    );
    assert.ok(copy);
    assert.equal(copy.getAttribute("aria-pressed"), "false");
    await turn(() => copy.click());
    assert.equal(
      document.querySelector("[data-mode=terms]").getAttribute("aria-pressed"),
      "false",
    );
  }
  assert.doesNotMatch(
    document.querySelector(".hm-meeting").textContent,
    /Только собеседники|С примером|Звук/,
  );
  await click(".hm-assistant-toggle");
  assert.deepEqual(
    [...document.querySelectorAll("[data-assistant]")].map(
      (b) => b.dataset.assistant,
    ),
    ["hybrid", "cloud", "local"],
  );
  assert.match(
    document.querySelector("[data-assistant=hybrid]").textContent,
    /локально.*Terra.*запрос/i,
  );
  assert.match(
    document.querySelector("[data-assistant=cloud]").textContent,
    /Terra/i,
  );
  assert.match(
    document.querySelector("[data-assistant=local]").textContent,
    /Gemma/i,
  );
  const summaryMode = document.querySelector(".hm-summary-route select");
  assert.ok(summaryMode);
  assert.equal(summaryMode.value, "local");
  assert.deepEqual([...summaryMode.options].map(o=>o.value),["local","ask","cloud"]);
  await turn(() => {
    summaryMode.value = "ask";
    summaryMode.dispatchEvent(new window.Event("change", {bubbles:true}));
  });
  assert.equal(localStorage.getItem("handymeet.summary-mode"),"ask");
  await click("[data-assistant=local]");
  assert.equal(localStorage.getItem("handymeet.assistant"), "local");
  const resetStyle = window.getComputedStyle(
    document.querySelector("[data-reset-modes]"),
  );
  assert.equal(resetStyle.minHeight, "44px");
  assert.equal(resetStyle.color, "var(--color-ink-2)");
  assert.ok(
    ["transparent", "rgba(0, 0, 0, 0)"].includes(resetStyle.backgroundColor),
  );
  if (process.env.HANDYMEET_TEST_PLAIN) await click("[data-reset-modes]");
  const normalSize = state.size,
    normalPosition = state.position;
  const checkNormal = () => {
    assert.ok(!document.querySelector(".hm-quick-bar"));
    assert.deepEqual(state.size, normalSize);
    assert.deepEqual(state.position, normalPosition);
    assert.equal(state.limits.minHeight, 440);
    assert.equal(state.limits.maxHeight, undefined);
    assert.equal(state.top, false);
  };

  const notify = async (action) => {
    await turn(() => {
      state.focused =
        action === "focus" || action === "tray" || action === "taskbar";
      state.notice(action);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 130));
    });
  };
  await turn(() => {
    state.notice("blur");
    state.notice("focus");
  });
  await notify("focus");
  assert.ok(!document.querySelector(".hm-quick-bar"));
  await notify("blur");
  assert.ok(
    !document.querySelector(".hm-quick-bar"),
    "Случайная потеря фокуса не сворачивает встречу",
  );
  const before = idle;
  assert.ok(before, "Есть таймер на 180 секунд");
  await turn(() => window.dispatchEvent(new window.Event("pointerdown")));
  assert.notEqual(idle.id, before.id);
  await turn(() => before.callback());
  assert.ok(!document.querySelector(".hm-quick-bar"));
  await turn(() => historyTab().click());
  assert.equal(idle, undefined);
  await notify("blur");
  assert.ok(!document.querySelector(".hm-quick-bar"));
  await turn(() => btn("meet.scenarios").click());
  await notify("blur");
  assert.ok(!document.querySelector(".hm-quick-bar"));
  await turn(() => meetingTab().click());
  await turn(() => idle.callback());
  assert.ok(document.querySelector(".hm-quick-bar"));
  await click(".hm-quick-restore");
  checkNormal();
  state.refuseShrink = true;
  state.minimized = true;
  await notify("taskbar-minimized");
  checkNormal();
  assert.match(document.body.textContent, /resize blocked/);
  state.refuseShrink = false;
  state.max = true;
  const shrink = async () => {
    await click(".hm-minimize");
    await act(async () => new Promise((r) => setTimeout(r, 130)));
    assert.ok(document.querySelector(".hm-quick-bar"));
    assert.ok(document.querySelector(".hm-panel-bar").hidden);
    assert.equal(state.size.width, 324);
    assert.equal(state.size.height, 56);
    assert.equal(state.limits.maxHeight, 56);
    assert.equal(state.position.x, 1186);
    assert.equal(state.top, true);
    assert.notEqual(localStorage.getItem("handymeet.overlay"), "on");
    assert.equal(state.starts, 0);
  };
  await shrink();
  await notify("focus");
  assert.ok(
    document.querySelector(".hm-quick-bar"),
    "Прямой фокус не раскрывает мини-панель",
  );
  await notify("blur");
  assert.ok(document.querySelector(".hm-quick-bar"));
  assert.equal(state.max, false);
  state.position = { x: 21, y: 70 };
  await click(".hm-quick-restore");
  checkNormal();
  assert.equal(state.max, true);
  state.max = false;
  await shrink();
  await notify("tray");
  checkNormal();
  const wakes = state.wakes;
  state.minimized = true;
  await notify("taskbar-minimized");
  assert.equal(state.minimized, false);
  assert.equal(state.wakes, wakes + 1);
  assert.ok(document.querySelector(".hm-quick-bar"));
  await notify("taskbar");
  checkNormal();
  await shrink();
  state.minimized = true;
  await turn(() => state.notice("taskbar-minimized"));
  await notify("blur");
  checkNormal();
  assert.equal(state.minimized, false);
  await shrink();
  await click(".hm-quick-hide");
  checkNormal();
  assert.equal(state.hidden, 1);
  await notify("blur");
  checkNormal();
  assert.equal(state.starts, 0);
  state.hidden = 0;
  if (process.env.HANDYMEET_TEST_DIRECT) await click(".hm-start");
  else {
    await shrink();
    await turn(() => {
      const b = document.querySelector(".hm-quick-start-now");
      b.click();
      b.click();
    });
  }
  assert.deepEqual(state.size, normalSize);
  assert.deepEqual(state.position, normalPosition);
  assert.ok(!document.querySelector(".hm-quick-bar"));
  assert.equal(state.starts, 1);
  assert.equal(state.summaryMode,"ask");
  assert.equal(state.automatic,false);
  assert.equal(idle, undefined);
  const find = (selector) => {
    const el = document.querySelector(selector);
    assert.ok(el, selector);
    return el;
  };
  const say = (id, text, source) =>
    turn(() =>
      state.listeners.forEach((h) =>
        h({
          payload: {
            utterance: {
              id,
              meeting_id: 42,
              source,
              speaker_id: source,
              speaker_name: source === "system" ? "Олег" : "Я",
              start_ms: (id === 220 ? 22.4 : id === 225 ? 26.4 : id) * 2000,
              end_ms:
                (id === 220 ? 22.4 : id === 225 ? 26.4 : id) * 2000 + 1400,
              text,
            },
          },
        }),
      ),
    );
  const focus = () => find(".hm-focus");
  const selectWord = (el, word) =>
    turn(() => {
      const selection = window.getSelection();
      const range = document.createRange();
      const offset = el.textContent.indexOf(word);
      assert.ok(offset >= 0, word);
      range.setStart(el.firstChild, offset);
      range.setEnd(el.firstChild, offset + word.length);
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new window.Event("selectionchange"));
    });
  const stopInOverlay = async () => {
    const stop = find(".hm-focus-bar .hm-focus-stop");
    assert.equal(stop.getAttribute("aria-label"), "Остановить встречу");
    assert.equal(stop.textContent, "");
    assert.ok(stop.querySelector("svg"));
    assert.equal(state.ends, 0);
    await turn(() => {
      stop.click();
      stop.click();
    });
    assert.equal(state.ends, 1);
  };
  const closeFocus = () => turn(() => find(".hm-focus-exit").click());
  const reopen = () => turn(() => find(".hm-focus-open").click());
  await notify("blur");
  assert.ok(!document.querySelector(".hm-quick-bar"));
  if (process.env.HANDYMEET_TEST_PLAIN) {
    assert.ok(
      document.querySelector(".hm-focus"),
      "Обычная встреча сразу открывает оверлей",
    );
    assert.match(focus().textContent, /Встреча/);
    assert.doesNotMatch(focus().textContent, /подсказк/i);
    await closeFocus();
    assert.equal(state.ends, 0);
    assert.equal(
      document.querySelectorAll(".hm-mode[aria-pressed=true]").length,
      0,
    );
    await reopen();
    assert.ok(focus());
    assert.ok(find(".hm-focus-stop"));
    if (process.env.HANDYMEET_TEST_PLAIN === "stop") {
      await stopInOverlay();
      assert.ok(document.querySelector(".hm-notes"));
      await act(async () => root.unmount());
      window.close();
      console.log("PASS stop in transcript-only meeting");
      return;
    }
    await say(6, "Расскажите про сжатие файлов", "system");
    state.answer = "Сжатие — Уменьшение размера файлов.";
    await selectWord(find('.hm-turn-preview [data-line-id="6"]'), "сжатие");
    await click(".hm-search-selection");
    assert.equal(focus().dataset.mode, "transcript");
    assert.equal(focus().dataset.split, "true");
    assert.match(find(".hm-focus-fresh").textContent, /Уменьшение размера/);
    await click(".hm-focus-fresh .hm-focus-dismiss");
    assert.equal(focus().dataset.split, "false");
    state.answer = "[SKIP]";
    await say(7, "Что означает кэд?", "system");
    await say(8, "Что такое SOLID?", "microphone");
    assert.ok(!document.querySelector(".hm-focus-fresh article"));
    await click(".hm-focus-enable");
    assert.doesNotMatch(find(".hm-focus-fresh").textContent, /SOLID/);
    assert.match(
      find(".hm-focus-fresh").textContent,
      /CAD.*Computer-Aided Design/s,
    );
    assert.equal(state.starts, 1);
    await stopInOverlay();
    assert.equal(state.ends, 1);
    assert.ok(document.querySelector(".hm-notes"));
    await act(async () => root.unmount());
    window.close();
    console.log("PASS regular meeting: automatic overlay, return and finish");
    return;
  }
  assert.match(focus().textContent, /Слушаю/);
  const separator = () => find('.hm-focus [role="separator"]');
  const splitKey = (key) =>
    turn(() =>
      separator().dispatchEvent(
        new window.KeyboardEvent("keydown", { key, bubbles: true }),
      ),
    );
  const splitHeight = () => Number(separator().getAttribute("aria-valuenow"));
  const defaultHeight = splitHeight();
  await splitKey("ArrowDown");
  assert.ok(
    splitHeight() > defaultHeight,
    "Разделитель увеличивает высоту расшифровки",
  );
  await splitKey("Home");
  assert.equal(
    splitHeight(),
    Number(separator().getAttribute("aria-valuemin")),
  );
  await splitKey("End");
  assert.equal(
    splitHeight(),
    Number(separator().getAttribute("aria-valuemax")),
  );
  await turn(() =>
    separator().dispatchEvent(
      new window.MouseEvent("dblclick", { bubbles: true }),
    ),
  );
  assert.equal(splitHeight(), defaultHeight);
  const statusBand = find(".hm-lookup-slot");
  assert.equal(focus().lastElementChild, statusBand, "Чипы находятся внизу");
  assert.equal(window.getComputedStyle(statusBand).height, "40px");
  assert.ok(window.getComputedStyle(find(".hm-focus-turns")).gridTemplateRows);
  assert.equal(statusBand.querySelectorAll(".lucide-loader-circle").length, 0);
  assert.ok(find(".hm-panel-bar").hidden);
  assert.equal(window.getComputedStyle(find(".hm-panel-bar")).display, "none");
  const checkAction = (sel) => {
    const css = window.getComputedStyle(find(sel));
    assert.ok(
      parseFloat(css.height) >= 44 && parseFloat(css.minWidth) >= 44,
      sel,
    );
  };
  checkAction(".hm-focus-stop");
  checkAction(".hm-focus-exit");
  const top = () => find('.hm-focus-bar button[aria-label="Поверх окон"]');
  checkAction(".hm-focus-top");
  assert.equal(state.top, true, "Подсказки открываются поверх окон");
  assert.equal(top().getAttribute("aria-pressed"), "true");
  await turn(() => top().click());
  assert.equal(state.top, false);
  await closeFocus();
  await reopen();
  assert.equal(top().getAttribute("aria-pressed"), "false");
  await turn(() => top().click());
  assert.equal(state.top, true);
  await closeFocus();
  assert.equal(state.top, false, "В обычном окне восстановлен свой режим");
  assert.equal(state.hidden, 0);
  assert.equal(state.ends, 0);
  assert.ok(!find(".hm-panel-bar").hidden);
  assert.equal(document.querySelector(".hm-focus"), null);
  assert.equal(state.startFocus, "");
  await click(".hm-tabs button:last-child");
  const summaryField = document.querySelector("[data-summary-focus]");
  assert.ok(summaryField);
  assert.equal(summaryField.value, "");
  await turn(() => {
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    ).set.call(summaryField, "Возражения клиентов");
    summaryField.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await click("[data-save-summary]");
  assert.equal(state.summaryFocus, "Возражения клиентов");
  await click(".hm-tabs button:first-child");
  await click(".hm-tabs button:last-child");
  assert.equal(find("[data-summary-focus]").value, "Возражения клиентов");
  await click(".hm-tabs button:first-child");
  const checkIndicator = () =>
    assert.equal(
      window.getComputedStyle(
        meetingTab().querySelector(".hm-nav-caption .hm-nav-state"),
      ).position,
      "absolute",
    );
  const recordingNow = () => {
    checkIndicator();
    assert.deepEqual(navMetrics(), stable);
    assert.equal(
      window.getComputedStyle(meetingTab()).color,
      "rgb(39, 120, 62)",
    );
    assert.equal(
      window.getComputedStyle(meetingTab().querySelector(".hm-record-dot"))
        .backgroundColor,
      "rgb(220, 38, 38)",
    );
    assert.equal(meetingTab().dataset.status, "recording");
    assert.ok(meetingTab().querySelector(".hm-record-dot"));
    assert.ok(!document.querySelector(".hm-start"));
  };
  recordingNow();
  await click(".hm-pause");
  assert.equal(meetingTab().dataset.status, "paused");
  checkIndicator();
  assert.ok(!meetingTab().querySelector(".hm-record-dot"));
  assert.ok(!document.querySelector(".hm-start"));
  await click(".hm-pause");
  recordingNow();
  await turn(() => historyTab().click());
  recordingNow();
  await click(".hm-history-row");
  assert.match(find(".hm-meeting").textContent, /Архивный пример/);
  recordingNow();
  await turn(() => meetingTab().click());
  assert.match(find(".hm-meeting").textContent, /Demo/);
  await click(".hm-assistant-toggle");
  await click("[data-assistant=cloud]");
  await click(".hm-assistant-confirm");
  assert.equal(state.cloud, true);
  assert.equal(state.automatic, true);
  assert.equal(state.summaryMode,"ask");
  assert.equal(localStorage.getItem("handymeet.assistant"), "local");
  await click(".hm-assistant-toggle");
  await click("[data-assistant=local]");
  await turn(() => btn("meet.scenarios").click());
  recordingNow();
  assert.equal(
    document.querySelector(".hm-meeting").parentElement.hidden,
    true,
  );
  assert.ok(find(".hm-scenario-list"));
  assert.ok(!document.querySelector(".hm-editor textarea"));
  await turn(() => btn("newScenario").click());
  const draft = find(".hm-editor .hm-fields");
  await turn(() => meetingTab().click());
  await turn(() => btn("meet.scenarios").click());
  assert.ok(document.body.contains(draft));
  await turn(() => document.querySelector('button[title^="Скрыть"]').click());
  assert.equal(state.hidden, 1);
  assert.equal(state.ends, 0);
  await turn(() => btn("Встреча").click());
  await reopen();
  await turn(() =>
    state.listeners.forEach((h) =>
      h({
        payload: {
          utterance: {
            id: 13,
            meeting_id: 42,
            source: "system",
            speaker_id: "guest",
            speaker_name: "Олег",
            start_ms: 1250,
            end_ms: 4000,
            text: process.env.HANDYMEET_TEST_WAV_RESULT
              ? JSON.parse(
                  require("node:fs")
                    .readFileSync(process.env.HANDYMEET_TEST_WAV_RESULT, "utf8")
                    .replace(/^\uFEFF/, ""),
                ).text
              : "Это вебхук",
          },
        },
      }),
    ),
  );
  assert.equal(state.journal.filter((x) => x.kind === "transcript").length, 1);
  assert.equal(state.journal.filter((x) => x.kind === "result").length, 1);
  assert.match(find(".hm-focus-fresh").textContent, /Webhook/);
  assert.ok(!document.querySelector('.hm-focus-known, [aria-label="Уже знаю"]'));
  assert.doesNotMatch(focus().textContent, /Уже знаю/);
  checkAction(".hm-focus-pin");
  checkAction(".hm-focus-dismiss");
  await turn(() => find(".hm-focus-pin").click());
  // jsdom has no layout or native dialog events. Simulate a wrap beyond two lines.
  Object.defineProperty(window.HTMLParagraphElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return this.textContent.length > 150 ? 160 : 0;
    },
  });
  const dlg = window.HTMLDialogElement.prototype;
  dlg.showModal = function () {
    this.setAttribute("open", "");
  };
  dlg.close = function () {
    this.removeAttribute("open");
    this.dispatchEvent(new window.Event("close"));
  };
  const longLine =
    "бэклог " +
    "обсудили текущие вопросы и следующий созвон ".repeat(8) +
    "до пятницы";
  const terms = [
    "онбординг",
    "роудмап",
    "джобс ту би дан",
    "ивент сорсинг",
    "дейли",
    "эй пи ай",
    "ретеншн",
    longLine,
    "эм ви пи",
  ];
  for (const [i, text] of terms.entries())
    await say(14 + i, text, "system");
  assert.equal(document.querySelectorAll(".hm-focus-turn").length, 10);
  assert.match(
    find(".hm-focus-turns").textContent,
    /Олег.*бэклог.*Олег.*эм ви пи/s,
  );
  const feed = find(".hm-focus-turns");
  assert.match(feed.textContent, /вебхук.*ретеншн/s);
  assert.equal(window.getComputedStyle(feed).overflowY, "auto");
  Object.defineProperties(feed, {
    scrollHeight: { value: 550 },
    clientHeight: { value: 90 },
  });
  await turn(() => {
    feed.scrollTop = 80;
    feed.dispatchEvent(new window.Event("scroll"));
  });
  assert.ok(find(".hm-jump-latest"));
  const whole = find('.hm-turn-preview [data-line-id="21"]');
  await click('.hm-turn-preview [data-line-id="21"]');
  assert.ok(!document.querySelector("dialog"), "Клик не открывает диалог");
  assert.equal(document.querySelectorAll(".hm-selected-actions button").length, 2);
  assert.equal(find(".hm-search-selection").textContent, "Найти термин");
  assert.equal(find(".hm-find-example").textContent, "Найти пример");
  assert.ok(find(".hm-search-selection").disabled);
  await turn(() => window.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Escape"})));
  assert.equal(document.querySelector(".hm-selected-actions"), null);
  assert.ok(focus());
  await selectWord(whole, "про");
  assert.equal(find(".hm-search-selection").title, "вопросы");
  assert.equal(find(".hm-selected-actions").children.length, 2);
  assert.equal(window.getComputedStyle(find(".hm-focus-turn")).overflow, "visible");
  assert.equal(document.querySelectorAll(".hm-focus-turn").length, 10);
  await turn(() => {
    const range = document.createRange();
    find('.hm-turn-preview [data-line-id="17"]').dispatchEvent(
      new window.MouseEvent("pointerdown", { bubbles: true }),
    );
    range.setStart(find('.hm-turn-preview [data-line-id="17"]').firstChild, 8);
    range.setEnd(find('.hm-turn-preview [data-line-id="19"]').firstChild, 4);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new window.Event("selectionchange"));
  });
  assert.equal(document.querySelector(".hm-selected-actions"), null);
  await turn(() => document.dispatchEvent(new window.Event("pointerup")));
  assert.equal(find(".hm-find-example").textContent, "Найти пример");
  assert.equal(find(".hm-search-selection").textContent, "Найти термин");
  assert.equal(find(".hm-search-selection").disabled, false);
  assert.match(find(".hm-search-selection").title, /сорсинг.*дейли.*эй/);
  assert.ok(!document.querySelector("dialog"));
  assert.ok(find(".hm-selected-actions").style.left);
  await turn(() => window.getSelection().removeAllRanges());
  const pointer = (type, y) =>
    separator().dispatchEvent(
      new window.MouseEvent(type, { clientY: y, bubbles: true }),
    );
  await turn(() => {
    pointer("pointerdown", 140);
    pointer("pointermove", 198);
    pointer("pointerup", 198);
  });
  assert.equal(splitHeight(), defaultHeight + 58, "Граница следует за мышью");
  assert.equal(
    window.getComputedStyle(find(".hm-focus-turn")).overflow,
    "visible",
  );
  const resize = (height) =>
    turn(() => {
      window.innerHeight = height;
      window.dispatchEvent(new window.Event("resize"));
    });
  const originalHeight = window.innerHeight;
  await resize(440);
  assert.ok(
    splitHeight() <= 100,
    "Зарезервировано место для закреплённой и новой подсказок",
  );
  await resize(originalHeight);
  assert.equal(splitHeight(), defaultHeight + 58);
  await say(220, "Спасибо", "system");
  assert.equal(feed.scrollTop, 80);
  await click(".hm-jump-latest");
  assert.equal(feed.scrollTop, 460);
  assert.ok(!document.querySelector(".hm-jump-latest"));
  const count = document.querySelectorAll(".hm-focus-fresh article").length;
  const checkCards = () => {
    assert.equal(
      window.getComputedStyle(find(".hm-card-feed")).overflowY,
      "auto",
    );
    assert.equal(
      window.getComputedStyle(find(".hm-focus-fresh article")).flexShrink,
      "0",
    );
  };
  checkCards();
  await resize(440);
  checkCards();
  await resize(originalHeight);
  assert.ok(count > 2, "Видна вся последняя минута");
  assert.match(find(".hm-focus-fresh").textContent, /MVP.*Backlog/s);
  assert.match(find(".hm-focus-pinned").textContent, /Webhook/);
  await turn(() => find(".hm-focus-fresh .hm-focus-dismiss").click());
  assert.equal(
    document.querySelectorAll(".hm-focus-fresh article").length,
    count - 1,
  );
  assert.match(find(".hm-focus-fresh").textContent, /Backlog/);
  await closeFocus();
  await reopen();
  assert.match(find(".hm-focus-pinned").textContent, /Webhook/);
  assert.doesNotMatch(find(".hm-focus-fresh").textContent, /MVP/);
  await turn(() => find(".hm-focus-fresh .hm-focus-pin").click());
  assert.match(find(".hm-focus-pinned").textContent, /Backlog/);
  assert.match(find(".hm-focus-count").textContent, /1 \/ 2/);
  await turn(() => find('[aria-label="Следующая закреплённая"]').click());
  assert.match(find(".hm-focus-pinned").textContent, /Webhook/);
  await turn(() => find('[aria-label="Предыдущая закреплённая"]').click());
  assert.match(find(".hm-focus-pinned").textContent, /Backlog/);
  await turn(() => find(".hm-focus-pinned .hm-focus-pin").click());
  assert.match(find(".hm-focus-pinned").textContent, /Webhook/);
  const realTime = Date.now;
  Date.now = () => realTime() + 61000;
  await closeFocus();
  await reopen();
  assert.equal(document.querySelector(".hm-focus-fresh article"), null);
  assert.match(find(".hm-focus-pinned").textContent, /Webhook/);
  await turn(() => find(".hm-focus-pinned .hm-focus-dismiss").click());
  assert.match(focus().textContent, /Пока без подсказок/);
  Date.now = realTime;
  assert.equal(document.querySelector(".hm-focus-pinned"), null);
  await turn(() =>
    window.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  assert.equal(document.querySelector(".hm-focus"), null);
  assert.equal(state.hidden, 1);
  assert.equal(state.journal.filter((x) => x.kind === "result").length, 10);
  await turn(() => find(".hm-tabs button:nth-child(2)").click());
  assert.equal(document.querySelectorAll(".hm-feed article").length, 10);
  await turn(() => find(".hm-feed article .hm-focus-pin").click());
  await reopen();
  assert.match(find(".hm-focus-pinned").textContent, /MVP/);
  state.answer =
    "**Идемпотентность** — " +
    "Повторное выполнение операции даёт тот же результат. ".repeat(22) +
    "Пример в самом конце.";
  assert.equal(
    splitHeight(),
    defaultHeight + 58,
    "Высота сохраняется после возврата в оверлей",
  );
  await say(23, "Что такое идемпотентность?", "system");
  assert.match(find(".hm-focus-fresh strong").textContent, /Идемпотентность/);
  assert.match(
    find(".hm-focus-fresh .hm-focus-body").textContent,
    /Пример в самом конце/,
  );
  assert.equal(
    window.getComputedStyle(find(".hm-focus-fresh .hm-focus-body")).overflow,
    "visible",
  );
  state.answer = "[SKIP]";
  await say(24, "Хорошо, спасибо", "microphone");
  assert.match(find(".hm-focus-fresh strong").textContent, /Идемпотентность/);
  // Поиск новой подсказки виден даже при закреплённой и свежей карточках.
  const wait = (ms) =>
    act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  const searching = () => document.querySelector(".hm-focus-search");
  state.hold = true;
  await say(25, "Что такое метод?", "system");
  await say(26, "Шардинг.", "system");
  assert.ok(!searching(), searching()?.textContent);
  await wait(330);
  const slot = find(".hm-lookup-slot");
  assert.equal(window.getComputedStyle(slot).height, "40px");
  assert.match(find(".hm-focus-search").textContent, /шардинг/i);
  assert.match(find(".hm-focus-pinned").textContent, /MVP/);
  assert.match(find(".hm-focus-fresh").textContent, /Идемпотентность/);
  assert.ok(!slot.querySelector(".lucide-loader-circle"));
  await say(225, "Что такое фрагментация?", "system");
  assert.match(find(".hm-focus-search").textContent, /шардинг.*фрагментация/i);
  assert.equal(window.getComputedStyle(slot).height, "40px");
  assert.equal(
    window.getComputedStyle(find(".hm-lookup-terms")).whiteSpace,
    "nowrap",
  );
  assert.equal(document.querySelectorAll(".hm-lookup-chip").length, 2);
  await say(226, "Что такое мультиплексор?", "system");
  const skipChip = find(
    '.hm-lookup-chip button[aria-label*="мультиплексор" i]',
  );
  await turn(() => skipChip.click());
  assert.doesNotMatch(slot.textContent, /мультиплексор/i);
  assert.match(slot.textContent, /шардинг.*фрагментация/i);
  state.answer = "Шардинг — Разделение данных.";
  await turn(() => state.reply());
  assert.match(find(".hm-focus-fresh strong").textContent, /Шардинг/);
  if (!process.env.HANDYMEET_TEST_COPY) {
    for (const area of [".hm-focus-fresh", ".hm-focus-pinned"]) {
      assert.ok(!document.querySelector(area + " .hm-focus-known"));
      assert.doesNotMatch(find(area).textContent, /Уже знаю/);
      assert.equal(
        find(area + " .hm-more").textContent.trim(),
        "Рассказать подробнее",
        "У каждой подсказки можно запросить пример",
      );
    }
    await click(".hm-focus-fresh .hm-focus-dismiss");
    assert.doesNotMatch(focus().textContent, /Разделение данных/);
  }
  assert.doesNotMatch(find(".hm-focus-search").textContent, /шардинг/i);
  assert.match(find(".hm-focus-search").textContent, /фрагментация/i);
  state.answer = "[SKIP]";
  await turn(() => state.reply());
  assert.ok(searching(), "Завершаем анимацию без задержки результата");
  await say(27, "Что такое репликация?", "system");
  await wait(325);
  assert.match(find(".hm-focus-search").textContent, /репликация/i);
  assert.ok(searching());
  state.hold = false;
  await turn(() => state.fail(Error("Помощник недоступен")));
  await wait(15);
  assert.ok(!searching(), searching()?.textContent);
  assert.ok(slot === find(".hm-lookup-slot"));
  assert.match(find(".hm-focus-error").textContent, /Помощник недоступен/);
  state.answer = "[SKIP]";
  const solidQuestion = process.env.HANDYMEET_TEST_SOLID
    ? JSON.parse(
        require("node:fs")
          .readFileSync(process.env.HANDYMEET_TEST_SOLID, "utf8")
          .replace(/^\uFEFF/, ""),
      ).text
    : "Объясни метод Солид?";
  await say(28, solidQuestion, "system");
  await say(29, "Как расшифровывается каждая буква?", "system");
  assert.match(find(".hm-focus-fresh").textContent, /SOLID/);
  assert.match(find(".hm-focus-fresh").textContent, /Liskov/i);
  if (process.env.HANDYMEET_TEST_RICE) {
    const recognized = JSON.parse(
      require("node:fs")
        .readFileSync(process.env.HANDYMEET_TEST_RICE, "utf8")
        .replace(/^\uFEFF/, ""),
    );
    await say(30, recognized.text, "system");
  } else {
    await say(30, "Что такое метод?", "system");
    await say(31, "Райс.", "system");
  }
  assert.match(find(".hm-focus-fresh").textContent, /RICE.*Reach.*Effort/s);
  assert.doesNotMatch(find(".hm-focus-fresh").textContent, /Метод —/);
  state.hold = true;
  await say(32, "Мы отправили посылку во вторник", "system");
  await wait(355);
  assert.ok(!searching(), "Обычная фраза не включает индикатор");
  state.hold = false;
  await turn(() => state.reply());
  await wait(20);
  assert.ok(!searching(), searching()?.textContent);
  await closeFocus();
  await turn(() => find(".hm-tabs button:first-child").click());
  assert.equal(state.starts, 1);
  assert.equal(state.ends, 0);
  assert.match(document.querySelector(".hm-meeting").textContent, /вебхук/);
  assert.equal(state.cloud, false);
  assert.equal(state.automatic, false);
  if (!process.env.HANDYMEET_TEST_COPY) {
    await click(".hm-assistant-toggle");
    assert.ok(!document.querySelector(".hm-familiar"));
    assert.doesNotMatch(find(".hm-assistant-options").textContent, /Уже знаю/);
    await click(".hm-assistant-toggle");
  }
  await reopen();
  await say(33, "Что означает кэд?", "system");
  assert.match(
    find(".hm-focus-fresh").textContent,
    /CAD.*Computer-Aided Design/s,
  );
  const target = find('.hm-turn-preview [data-line-id="21"]');
  const savedText = target.textContent;
  state.answer = "Текущие вопросы — Выбранный фрагмент.";
  await selectWord(target, "ущие воп");
  assert.equal(find(".hm-search-selection").title, "текущие вопросы");
  assert.equal(find(".hm-search-selection").textContent, "Найти термин");
  await turn(() =>
    find(".hm-card-feed").dispatchEvent(new window.Event("scroll")),
  );
  await click(".hm-search-selection");
  const request = JSON.stringify(state.requests.at(-1));
  assert.match(request, /текущие вопросы/i);
  assert.doesNotMatch(request, /и следующий созвон/);
  assert.equal(target.textContent, savedText);
  assert.match(find(".hm-focus-fresh").textContent, /Выбранный фрагмент/);
  assert.ok(!document.querySelector(".hm-search-selection"));
  if (!process.env.HANDYMEET_TEST_COPY) {
    state.hold = true;
    const before = state.requests.length;
    const nativeTimeout = window.setTimeout;
    const slowUpdates = [];
    window.setTimeout = function (fn, ms, ...args) {
      if (ms === 15000) slowUpdates.push(fn);
      return nativeTimeout.call(window, fn, ms, ...args);
    };
    await click(".hm-focus-fresh .hm-more");
    assert.equal(state.requests.length, before + 1);
    assert.match(JSON.stringify(state.requests.at(-1)), /текущие вопросы/i);
    assert.equal(find(".hm-example-cancel").textContent, "Отменить");
    assert.ok(!document.querySelector(".hm-more-progress"));
    await wait(325);
    assert.ok(find(".hm-more-progress"));
    const card = ".hm-focus-fresh article:has(.hm-example-result)";
    const fold = card + " .hm-hint-fold";
    assert.ok(find(card + " .hm-example-cancel"));
    assert.match(find(fold).textContent,/Свернуть/);
    await click(fold);
    assert.match(find(fold).textContent,/Раскрыть/);
    assert.ok(!document.querySelector(card + " .hm-focus-body"));
    assert.ok(find(card + " .hm-more-progress"));
    await click(fold);
    assert.ok(find(card + " .hm-example-cancel"));
    assert.equal(state.requests.length, before + 1);
    await turn(() => {
      const range = document.createRange();
      range.setStart(
        find('.hm-turn-preview [data-line-id="17"]').firstChild,
        8,
      );
      range.setEnd(find('.hm-turn-preview [data-line-id="19"]').firstChild, 4);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new window.Event("selectionchange"));
    });
    await click(".hm-find-example");
    assert.equal(state.waiting.length, 2);
    const sent = JSON.stringify(state.requests.at(-1));
    assert.match(sent, /сорсинг.*дейли.*эй пи/s);
    assert.doesNotMatch(sent, /ивент|пи ай|Олег|ретеншн|текущие вопросы/);
    window.setTimeout = nativeTimeout;
    assert.equal(document.querySelectorAll(".hm-example-result").length, 2);
    await closeFocus();
    await reopen();
    assert.equal(
      document.querySelectorAll(".hm-example-result").length,
      2,
      "Requests must survive returning to the meeting panel",
    );
    await turn(() => slowUpdates.forEach((run) => run()));
    for (const item of document.querySelectorAll(".hm-example-result")) {
      assert.match(item.textContent, /Всё ещё ищу/);
      assert.ok(item.querySelector(".hm-example-cancel"));
    }
    await click(".hm-example-cancel");
    assert.equal(state.waiting.length, 1);
    await turn(() => state.fail(Error("Нет ответа")));
    assert.match(find(".hm-example-result").textContent, /Нет ответа/);
    await click(".hm-example-retry");
    state.answer = "Пример по запросу";
    await turn(() => state.reply());
    assert.match(find(".hm-example-result").textContent, /Пример по запросу/);
    assert.ok(find(card + " .hm-example-result .hm-focus-body"));
    await click(".hm-example-fold");
    assert.doesNotMatch(
      find(".hm-example-result").textContent,
      /Пример по запросу/,
    );
    await click(".hm-example-fold");
    assert.match(find(".hm-example-result").textContent, /Пример по запросу/);
    await click(".hm-example-dismiss");
    assert.equal(document.querySelector(".hm-example-result"), null);
    state.hold = false;
    await selectWord(find('.hm-turn-preview [data-line-id="21"]'), "ущие воп");
    await click(".hm-find-example");
    assert.match(JSON.stringify(state.requests.at(-1)), /текущие вопросы/i);
    assert.doesNotMatch(
      JSON.stringify(state.requests.at(-1)),
      /следующий созвон/,
    );
    await click(".hm-example-dismiss");
    await click('.hm-turn-preview [data-line-id="17"]');
    assert.equal(document.querySelector("dialog"), null);
    assert.equal(find(".hm-selected-actions").children.length, 2);
    await click(".hm-selected-actions .hm-find-example");
    assert.match(JSON.stringify(state.requests.at(-1)), /ивент сорсинг/);
    assert.ok(!document.querySelector("dialog"));
    await click(".hm-example-dismiss");
    assert.equal(state.ends, 0);
    state.hold = false;

    // Микрофон остаётся в расшифровке. Термин и пример вызываются только вручную.
    const beforeSelf = state.requests.length;
    const beforeDetect = state.detectCount;
    const beforeRecheck = state.recheck;
    const resultCount = () => state.journal.filter((x) => x.kind === "result").length;
    const beforeCards = resultCount();
    await say(34, "Что такое SOLID?", "microphone");
    await say(35, "Что такое балансировка?", "microphone");
    assert.equal(state.requests.length, beforeSelf);
    assert.equal(state.detectCount, beforeDetect);
    assert.equal(state.recheck, beforeRecheck);
    assert.equal(resultCount(), beforeCards);
    assert.match(find(".hm-focus-turns").textContent, /Олег.*Я.*балансировка/s);
    await turn(() => {
      const range = document.createRange();
      range.setStart(find('.hm-turn-preview [data-line-id="33"]').firstChild, 10);
      range.setEnd(find('.hm-turn-preview [data-line-id="34"]').firstChild, 15);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new window.Event("selectionchange"));
    });
    assert.match(find(".hm-search-selection").title, /кэд.*SOLID/s);
    assert.ok(find(".hm-find-example"));
    const self = find('.hm-turn-preview [data-line-id="35"]');
    await selectWord(self, "балансировка");
    state.answer = "Балансировка — распределение запросов.";
    await click(".hm-search-selection");
    assert.equal(state.requests.length, beforeSelf + 1);
    assert.equal(state.recheck.utteranceId, 35);
    assert.equal(state.recheck.manual, true);
    assert.match(find(".hm-focus-fresh").textContent, /распределение запросов/);
    await selectWord(self, "балансировка");
    state.answer = "Пример распределения.";
    await click(".hm-find-example");
    assert.equal(state.requests.length, beforeSelf + 2);
    assert.match(find(".hm-example-result").textContent, /Пример распределения/);
    await click(".hm-example-dismiss");
  }
  await stopInOverlay();
  assert.equal(state.ends, 1);
  assert.ok(!nav().querySelector(".hm-record-dot"));
  assert.equal(historyTab().getAttribute("aria-pressed"), "true");
  const notes = document.querySelector(".hm-notes");
  for (const text of [
    "Изменить план",
    "Согласовали поставку",
    "Заказать коробки",
    "Лена",
    "к среде",
    "00:01",
    "Для образцов",
  ])
    assert.ok(notes.textContent.includes(text), text);
  await turn(() => notes.querySelector("summary").click());
  assert.equal(notes.querySelector("details").open, true);
  await turn(() =>
    state.stateEvent({
      payload: {
        meeting: {
          id: 42,
          status: "done",
          speakers: [],
          utterances: [],
          title: "Demo",
          notes: { method: "model", summary: "Дополненные итоги" },
        },
      },
    }),
  );
  assert.match(find(".hm-notes").textContent, /Дополненные итоги/);
  await turn(() => meetingTab().click());
  assert.ok(find(".hm-start"));
  assert.equal(state.starts, 1);
  await turn(() => root.unmount());
  assert.equal(state.listeners.size, 0);
  console.log(
    "PASS React: RICE, stable tabs, scenario settings and summary focus, reserved progress, SOLID, loading, error, always on top, compact entry, 10 hints, pins, dismiss, both speakers, manual microphone lookup, exit, resume, Escape, notes and cleanup",
  );
  window.close();
})()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
