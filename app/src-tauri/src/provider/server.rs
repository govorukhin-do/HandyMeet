//! A single JSONL connection. Every request has a fresh, ephemeral thread.
//! Only pre-submission compatibility failures may fall back to codex exec.
use super::*;
use std::collections::HashMap;
use std::sync::atomic::AtomicU64;
use tokio::time::Instant;
#[cfg(not(test))]
const IDLE: Duration = Duration::from_secs(90);
#[cfg(test)]
const IDLE: Duration = Duration::from_secs(3);

fn idle_deadline(now: Instant, idle: bool, since: &mut Option<Instant>) -> Instant {
    if idle {
        *since.get_or_insert(now) + IDLE
    } else {
        *since = None;
        now + IDLE
    }
}
fn default_gateway(value: &Value, base: &str) -> bool {
    value.is_null()
        || value
            .as_str()
            .is_some_and(|url| url.strip_suffix('/').unwrap_or(url) == base)
}

use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::{ChildStdin, ChildStdout},
    sync::{mpsc, oneshot},
};

static NEXT: AtomicU64 = AtomicU64::new(1);
static SERVICE: Mutex<Option<mpsc::UnboundedSender<Control>>> = Mutex::new(None);
const DISCONNECTED: &str = "Codex прервал запрос. Повторите поиск.";
const INCOMPATIBLE: &str = "Нужен совместимый сервер Codex.";
const NO_ANSWER: &str = "Codex не ответил. Проверьте подключение и лимит подписки.";
type Output = Result<String, String>;
type Lines = tokio::io::Lines<BufReader<ChildStdout>>;
enum Control {
    Open(u64, Request),
    Cancel(u64),
    Quit,
}

pub(super) fn shutdown() {
    if let Some(tx) = SERVICE.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = tx.send(Control::Quit);
    }
}
struct OnCancel(u64, mpsc::UnboundedSender<Control>);
impl Drop for OnCancel {
    fn drop(&mut self) {
        let _ = self.1.send(Control::Cancel(self.0));
    }
}
enum Phase {
    Opening,
    Checking(String),
    Submitting(String),
    Streaming(Answer),
}
struct Request {
    meeting: Access,
    model: &'static str,
    input: String,
    preview: Option<Preview>,
    reply: oneshot::Sender<Output>,
    phase: Phase,
}
impl Request {
    fn thread(&self) -> Option<&str> {
        match &self.phase {
            Phase::Opening => None,
            Phase::Checking(id) | Phase::Submitting(id) => Some(id),
            Phase::Streaming(s) => Some(&s.thread),
        }
    }
    fn cancelled(&self) -> bool {
        self.reply.is_closed() || shutting_down() || !self.meeting.allowed()
    }
}

// Reserve five distinct RPC IDs per request. Notifications are correlated
// through the ephemeral thread and turn IDs, never by completion order.
enum Transition {
    Send(Value),
    Stop(&'static str),
    Ignore,
}
impl Request {
    fn disconnect(&self) -> &'static str {
        match self.phase {
            Phase::Opening | Phase::Checking(_) => INCOMPATIBLE,
            _ => DISCONNECTED,
        }
    }
    fn advance(&mut self, raw: u64, result: &Value, disabled: &Value) -> Transition {
        let cancelled = self.cancelled();
        match (&self.phase, raw % 10) {
            (Phase::Opening, 0) => {
                if !safe_thread(result, self.model) {
                    if let Some(id) = result["thread"]["id"].as_str() {
                        self.phase = Phase::Checking(id.to_owned());
                    }
                    return Transition::Stop(INCOMPATIBLE);
                }
                let thread = result["thread"]["id"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned();
                self.phase = Phase::Checking(thread.clone());
                if cancelled {
                    return Transition::Stop(DISCONNECTED);
                }
                Transition::Send(
                    json!({"id":raw+1,"method":"mcpServerStatus/list","params":{"threadId":thread,"limit":256}}),
                )
            }
            (Phase::Checking(thread), 1) => {
                if cancelled {
                    self.input.clear();
                    return Transition::Stop(DISCONNECTED);
                }
                if !isolated(result, disabled) {
                    return Transition::Stop(INCOMPATIBLE);
                }
                let request = json!({"id":raw+1,"method":"turn/start","params":{"threadId":thread,"effort":"low","input":[{"type":"text","text":self.input}]}});
                self.input.clear();
                self.phase = Phase::Submitting(thread.clone());
                Transition::Send(request)
            }
            (Phase::Submitting(thread), 2) => {
                let Some(turn) = result["turn"]["id"].as_str() else {
                    return Transition::Stop(NO_ANSWER);
                };
                self.phase = Phase::Streaming(Answer::new(thread, turn));
                if cancelled {
                    Transition::Stop(DISCONNECTED)
                } else {
                    Transition::Ignore
                }
            }
            _ => Transition::Ignore,
        }
    }
}

pub(super) async fn request(
    meeting: impl Into<Access>,
    model: &'static str,
    input: &str,
    preview: Option<Preview>,
) -> Output {
    let meeting=meeting.into();
    let (reply, receive) = oneshot::channel();
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let sender = {
        let mut service = SERVICE.lock().unwrap_or_else(|e| e.into_inner());
        if shutting_down() || !meeting.allowed() {
            return Err("Поиск отменён".into());
        }
        if service.as_ref().is_none_or(|sender| sender.is_closed()) {
            let (send, rx) = mpsc::unbounded_channel();
            tokio::spawn(serve(rx));
            *service = Some(send);
        }
        service.as_ref().unwrap().clone()
    };
    sender
        .send(Control::Open(
            id,
            Request {
                meeting,
                model,
                input: input.to_owned(),
                preview,
                reply,
                phase: Phase::Opening,
            },
        ))
        .map_err(|_| INCOMPATIBLE.to_owned())?;
    let _guard = OnCancel(id, sender);
    receive.await.map_err(|_| DISCONNECTED.to_owned())?
}

pub(super) fn fallback(reason: &str) -> bool {
    reason == INCOMPATIBLE
}
pub(super) fn chatgpt(r: &Value) -> bool {
    r["account"]["type"] == "chatgpt"
}
pub(super) fn safe_thread(r: &Value, model: &str) -> bool {
    r["thread"]["ephemeral"] == true
        && r["thread"]["id"].as_str().is_some_and(|v| !v.is_empty())
        && r["modelProvider"] == "openai"
        && r["model"] == model
        && r["approvalPolicy"] == "never"
        && r["sandbox"]["type"] == "readOnly"
        && r["sandbox"]["networkAccess"] == false
        && r["instructionSources"]
            .as_array()
            .is_some_and(Vec::is_empty)
}

fn isolated(inventory: &Value, disabled: &Value) -> bool {
    inventory["nextCursor"].is_null()
        && inventory["data"].as_array().is_some_and(|items| {
            items.iter().all(|item| {
                item["name"]
                    .as_str()
                    .is_some_and(|n| disabled[n]["enabled"] == false)
                    && item["tools"]
                        .as_object()
                        .is_some_and(serde_json::Map::is_empty)
                    && item["resources"].as_array().is_some_and(Vec::is_empty)
                    && item["resourceTemplates"]
                        .as_array()
                        .is_none_or(Vec::is_empty)
            })
        })
}

pub(super) struct Answer {
    thread: String,
    turn: String,
    item: Option<String>,
    text: String,
    previewed: bool,
    final_message: Option<String>,
}
impl Answer {
    pub(super) fn new(thread: &str, turn: &str) -> Self {
        Self {
            thread: thread.into(),
            turn: turn.into(),
            item: None,
            text: String::new(),
            previewed: false,
            final_message: None,
        }
    }
    pub(super) fn delta(&mut self, p: &Value) -> Option<String> {
        if self.previewed || p["threadId"] != self.thread || p["turnId"] != self.turn {
            return None;
        }
        let item = p["itemId"].as_str()?;
        if self.item.as_deref() != Some(item) {
            self.item = Some(item.to_owned());
            self.text.clear();
        }
        self.text.push_str(p["delta"].as_str()?);
        let s = self.text.trim_start();
        if s.starts_with('[') || s.starts_with('{') {
            return None;
        }
        for (offset, ch) in s.char_indices() {
            let end = offset + ch.len_utf8();
            if matches!(ch, '.' | '!' | '?')
                && s[end..].starts_with(char::is_whitespace)
                && s[..end].chars().count() >= 15
            {
                self.previewed = true;
                return Some(s[..end].trim().to_string());
            }
        }
        None
    }
    fn event(&mut self, method: &str, p: &Value, preview: &Option<Preview>) -> Option<Output> {
        if p["threadId"] != self.thread {
            return None;
        }
        if method == "turn/completed" && p["turn"]["id"] == self.turn {
            if p["turn"]["status"] != "completed" {
                return Some(Err(NO_ANSWER.into()));
            }
            return Some(
                self.final_message
                    .take()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| NO_ANSWER.into()),
            );
        }
        if p["turnId"] != self.turn {
            return None;
        }
        match method {
            "item/agentMessage/delta" => {
                if let Some(send) = preview {
                    if let Some(part) = self.delta(p) {
                        send(part)
                    }
                }
            }
            "item/completed"
                if p["item"]["type"] == "agentMessage" && p["item"]["phase"] != "commentary" =>
            {
                self.final_message = p["item"]["text"].as_str().map(str::to_owned);
            }
            _ => (),
        };
        None
    }
}

async fn write(stdin: &mut ChildStdin, r: Value) -> std::io::Result<()> {
    let mut bytes = r.to_string().into_bytes();
    bytes.push(b'\n');
    timeout(Duration::from_secs(5), stdin.write_all(&bytes))
        .await
        .map_err(|_| std::io::ErrorKind::TimedOut)?
}
async fn rpc(
    stdin: &mut ChildStdin,
    lines: &mut Lines,
    id: u64,
    method: &str,
    params: Value,
) -> Option<Value> {
    write(stdin, json!({"id":id,"method":method,"params":params}))
        .await
        .ok()?;
    loop {
        let event: Value = serde_json::from_str(&lines.next_line().await.ok()??).ok()?;
        if event.get("method").is_some() && event.get("id").is_some() {
            return None;
        }
        if event["id"] == id {
            return event.get("result").cloned();
        }
    }
}

async fn initialize(stdin: &mut ChildStdin, lines: &mut Lines) -> Option<Value> {
    rpc(stdin,lines,1,"initialize",json!({"clientInfo":{"name":"handymeet","title":"HandyMeet","version":"1.0.0"},"capabilities":{"experimentalApi":true}})).await?;
    write(stdin, json!({"method":"initialized","params":{}}))
        .await
        .ok()?;
    let account = rpc(
        stdin,
        lines,
        2,
        "account/read",
        json!({"refreshToken":false}),
    )
    .await?;
    if !chatgpt(&account) {
        return None;
    }
    // app-server does not support --ignore-user-config. Empty maps merge with
    // configured servers. Override every key, then inspect the actual thread.
    let config = rpc(
        stdin,
        lines,
        3,
        "config/read",
        json!({"includeLayers":false}),
    )
    .await?;
    // A custom gateway requires separate consent. The fallback ignores user config.
    let cfg = &config["config"];
    if !cfg.is_object()
        || !cfg["model_providers"]["openai"].is_null()
        || !default_gateway(&cfg["openai_base_url"], "https://api.openai.com/v1")
        || !default_gateway(&cfg["chatgpt_base_url"], "https://chatgpt.com/backend-api")
    {
        return None;
    }
    let mut disabled = json!({});
    if !config["config"]["mcp_servers"].is_null() {
        for k in config["config"]["mcp_servers"].as_object()?.keys() {
            disabled[k] = json!({"enabled":false});
        }
    }
    Some(disabled)
}
fn start(id: u64, model: &str, disabled: &Value) -> Value {
    json!({"id":id*10,"method":"thread/start","params":{
       "model":model,"modelProvider":"openai","allowProviderModelFallback":false,
       "ephemeral":true,"approvalPolicy":"never","sandbox":"read-only",
       "environments":[],"selectedCapabilityRoots":[],"dynamicTools":[],
       "baseInstructions":INSTRUCTIONS,"developerInstructions":"Не вызывай инструменты.",
       "config":{"web_search":"disabled","notify":[],"mcp_servers":disabled}
    }})
}
fn interrupted(id: u64, answer: &Answer) -> Value {
    json!({"id":id*10+3,"method":"turn/interrupt","params":{"threadId":answer.thread,"turnId":answer.turn}})
}
async fn release(stdin: &mut ChildStdin, id: u64, thread: &str) -> std::io::Result<()> {
    write(
        stdin,
        json!({"id":id*10+4,"method":"thread/unsubscribe","params":{"threadId":thread}}),
    )
    .await
}

async fn serve(mut rx: mpsc::UnboundedReceiver<Control>) {
    let Some(Control::Open(first_id, first)) = rx.recv().await else {
        return;
    };
    let mut jobs = HashMap::from([(first_id, first)]);
    let _ = run(&mut rx, &mut jobs).await;
    rx.close();
    while let Ok(action) = rx.try_recv() {
        if let Control::Open(id, r) = action {
            jobs.insert(id, r);
        }
    }
    for (_, job) in jobs {
        // Never repeat a submitted prompt. No silent retries after a provider error.
        let reason = job.disconnect();
        let _ = job.reply.send(Err(reason.into()));
    }
}

async fn run(
    rx: &mut mpsc::UnboundedReceiver<Control>,
    jobs: &mut HashMap<u64, Request>,
) -> Result<(), ()> {
    let mut process = command().map_err(|_| ())?;
    let mut child = process
        .args([
            "app-server",
            "--stdio",
            "-c",
            "model_provider=\"openai\"",
            "-c",
            "notify=[]",
            "-c",
            "project_doc_max_bytes=0",
            "-c",
            "history.persistence=\"none\"",
            "--disable",
            "multi_agent",
            "--disable",
            "code_mode",
        ])
        .args(SAFETY)
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ())?;
    let mut stdin = child.stdin.take().ok_or(())?;
    let mut lines = BufReader::new(child.stdout.take().ok_or(())?).lines();
    let disabled = timeout(Duration::from_secs(10), initialize(&mut stdin, &mut lines))
        .await
        .ok()
        .flatten()
        .ok_or(())?;
    jobs.retain(|_, r| !r.cancelled());
    for (id, r) in jobs.iter() {
        write(&mut stdin, start(*id, r.model, &disabled))
            .await
            .map_err(|_| ())?;
    }

    let mut idle_since = None;
    loop {
        // Account/model notifications must never extend an idle server's lifetime.
        let idle = jobs.values().all(Request::cancelled);
        let deadline = idle_deadline(Instant::now(), idle, &mut idle_since);
        tokio::select! {
            biased;
            command=rx.recv()=> match command {
                Some(Control::Open(id,r))=>{
                    if r.cancelled(){continue}
                    let req=start(id,r.model,&disabled);
                    jobs.insert(id,r);
                    write(&mut stdin,req).await.map_err(|_|())?;
                },
                Some(Control::Cancel(id))=>{
                    if let Some(r)=jobs.get_mut(&id){
                       // The pending reply may still be needed for cleanup.
                       r.input.clear();
                       r.preview=None;
                    }
                    // A late turn ID will also be handled by advance().
                    if matches!(jobs.get(&id).map(|r|&r.phase),Some(Phase::Streaming(_))) {
                        stop(&mut stdin,jobs,id,DISCONNECTED).await?;
                    }
                },
                Some(Control::Quit)|None=>return Ok(()),
            },
            _=tokio::time::sleep_until(deadline), if idle=>return Ok(()),
            line=lines.next_line()=>{
                let packet:Value=serde_json::from_str(&line.map_err(|_|())?.ok_or(())?).map_err(|_|())?;
                receive(&mut stdin,jobs,&disabled,packet).await?;
            },
        }
    }
}

async fn stop(
    stdin: &mut ChildStdin,
    jobs: &mut HashMap<u64, Request>,
    id: u64,
    reason: &str,
) -> Result<(), ()> {
    if let Some(r) = jobs.remove(&id) {
        if let Phase::Streaming(answer) = &r.phase {
            write(stdin, interrupted(id, answer))
                .await
                .map_err(|_| ())?;
        }
        if let Some(thread) = r.thread() {
            release(stdin, id, thread).await.map_err(|_| ())?;
        }
        let _ = r.reply.send(Err(reason.into()));
    }
    Ok(())
}

async fn receive(
    stdin: &mut ChildStdin,
    jobs: &mut HashMap<u64, Request>,
    disabled: &Value,
    packet: Value,
) -> Result<(), ()> {
    if let Some(method) = packet["method"].as_str() {
        // Never perform tool calls or approve work on behalf of the caller.
        if packet.get("id").is_some() {
            return Err(());
        }
        let p = &packet["params"];
        if method == "account/updated" && p["authMode"] != "chatgpt" {
            return Err(());
        }
        let Some(thread) = p["threadId"].as_str() else {
            return Ok(());
        };
        let Some((&id, r)) = jobs.iter_mut().find(|(_, r)| r.thread() == Some(thread)) else {
            return Ok(());
        };
        if r.cancelled() && matches!(r.phase, Phase::Streaming(_)) {
            return stop(stdin, jobs, id, DISCONNECTED).await;
        }
        if let Phase::Streaming(ref mut answer) = r.phase {
            if let Some(out) = answer.event(method, p, &r.preview) {
                if let Some(done) = jobs.remove(&id) {
                    let _ = done.reply.send(out);
                }
                release(stdin, id, thread).await.map_err(|_| ())?;
            }
        }
        return Ok(());
    }
    let Some(raw) = packet["id"].as_u64() else {
        return Ok(());
    };
    let id = raw / 10;
    let Some(r) = jobs.get_mut(&id) else {
        return Ok(());
    };
    match r.advance(raw, &packet["result"], disabled) {
        Transition::Send(msg) => write(stdin, msg).await.map_err(|_| ()),
        Transition::Stop(reason) => stop(stdin, jobs, id, reason).await,
        Transition::Ignore => Ok(()),
    }
}

#[cfg(test)]
mod server_tests {
    use super::*;
    #[test]
    fn metadata_notifications_do_not_restart_idle_timer() {
        let mut idle_since = None;
        let now = Instant::now();
        let deadline = idle_deadline(now, true, &mut idle_since);
        assert_eq!(
            idle_deadline(now + Duration::from_secs(1), true, &mut idle_since),
            deadline
        );
        idle_deadline(now + Duration::from_secs(1), false, &mut idle_since);
        assert!(idle_since.is_none());
        assert!(idle_deadline(now + Duration::from_secs(2), true, &mut idle_since) > deadline);
    }
    #[test]
    fn default_gateway_accepts_a_trailing_slash_only() {
        let base = "https://chatgpt.com/backend-api";
        assert!(default_gateway(&json!(format!("{base}/")), base));
        assert!(default_gateway(&json!(base), base));
        assert!(!default_gateway(
            &json!("https://example.org/backend-api/"),
            base
        ));
        assert!(!default_gateway(&json!(format!("{base}/extra")), base));
    }
    fn mock_request() -> (Request, oneshot::Receiver<Output>) {
        let (tx, rx) = oneshot::channel();
        select(79215, true);
        (
            Request {
                meeting: Access::Manual(79215),
                model: HINT_MODEL,
                input: "dummy text".into(),
                preview: None,
                reply: tx,
                phase: Phase::Opening,
            },
            rx,
        )
    }
    fn actor_thread() -> Value {
        json!({"thread":{"id":"test","ephemeral":true},"approvalPolicy":"never","sandbox":{"type":"readOnly","networkAccess":false},"modelProvider":"openai","model":HINT_MODEL,"instructionSources":[]})
    }
    #[test]
    fn no_text_before_inventory_and_no_double_submission() {
        let (mut r, _rx) = mock_request();
        let pre = start(90, r.model, &json!({}));
        assert!(!pre.to_string().contains("dummy text"));
        let Transition::Send(audit) = r.advance(900, &actor_thread(), &json!({})) else {
            panic!()
        };
        assert_eq!(audit["method"], "mcpServerStatus/list");
        assert!(!audit.to_string().contains("dummy text"));
        let Transition::Send(send) = r.advance(901, &json!({"data":[]}), &json!({})) else {
            panic!()
        };
        assert_eq!(send["method"], "turn/start");
        assert_eq!(send["params"]["input"][0]["text"], "dummy text");
        assert!(matches!(
            r.advance(901, &json!({"data":[]}), &json!({})),
            Transition::Ignore
        ));
        assert!(r.input.is_empty());
        assert!(!fallback(r.disconnect()));
        assert!(matches!(
            r.advance(902, &json!({"turn":{"id":"turn"}}), &json!({})),
            Transition::Ignore
        ));
        assert!(!fallback(r.disconnect()));
    }
    #[test]
    fn inventory_blocks_available_tools_unreported_servers_and_pagination() {
        let off = json!({"demo":{"enabled":false}});
        let clean =
            json!({"data":[{"name":"demo","tools":{},"resources":[],"resourceTemplates":[]}]});
        assert!(isolated(&clean, &off));
        assert!(!isolated(&clean, &json!({})));
        let mut dirty = clean.clone();
        dirty["data"][0]["tools"] = json!({"tool":{}});
        assert!(!isolated(&dirty, &off));
        let mut paginated = clean;
        paginated["nextCursor"] = json!("next");
        assert!(!isolated(&paginated, &off));
    }
    #[test]
    fn cancellation_between_thread_start_and_inventory_skips_submission() {
        let (mut r, rx) = mock_request();
        r.advance(100, &actor_thread(), &json!({}));
        drop(rx);
        assert!(matches!(
            r.advance(101, &json!({"data":[]}), &json!({})),
            Transition::Stop(_)
        ));
        assert!(r.input.is_empty());
    }
    #[test]
    fn late_turn_id_after_drop_triggers_a_targeted_interrupt() {
        let (mut r, rx) = mock_request();
        r.advance(100, &actor_thread(), &json!({}));
        r.advance(101, &json!({"data":[]}), &json!({}));
        drop(rx);
        assert!(matches!(
            r.advance(102, &json!({"turn":{"id":"arrived"}}), &json!({})),
            Transition::Stop(_)
        ));
        let Phase::Streaming(a) = &r.phase else {
            panic!()
        };
        let interrupt = interrupted(10, a);
        assert_eq!(interrupt["method"], "turn/interrupt");
        assert_eq!(interrupt["params"]["turnId"], "arrived");
    }
    #[test]
    fn terminal_notifications_do_not_cross_threads() {
        let mut a = Answer::new("a", "first");
        let completed =
            |id: &str| json!({"threadId":id,"turn":{"id":"first","status":"completed"}});
        let final_message =
            json!({"threadId":"a","turnId":"first","item":{"type":"agentMessage","text":"ответ"}});
        assert!(a.event("item/completed", &final_message, &None).is_none());
        assert!(a.event("turn/completed", &completed("b"), &None).is_none());
        assert_eq!(
            a.event("turn/completed", &completed("a"), &None),
            Some(Ok("ответ".into()))
        );
    }

    #[tokio::test]
    #[ignore = "Synthetic subscription test of the persistent transport"]
    async fn terra_app_server() {
        let meeting = 79864;
        select(meeting, true);
        let start = std::time::Instant::now();
        let preview: Preview = std::sync::Arc::new(move |text| {
            println!(
                "First sentence in {:?} ({} chars)",
                start.elapsed(),
                text.chars().count()
            );
        });
        let example="В двух коротких предложениях объясни термин Kanban. Сначала определение. Затем пример.";
        let answer = timeout(
            Duration::from_secs(55),
            request(meeting, HINT_MODEL, example, Some(preview)),
        )
        .await
        .unwrap()
        .unwrap();
        println!(
            "Cold answer in {:?} ({} chars)",
            start.elapsed(),
            answer.chars().count()
        );
        assert!(
            answer.to_lowercase().contains("kanban") || answer.to_lowercase().contains("канбан")
        );
        let start = std::time::Instant::now();
        let warm = request(meeting, HINT_MODEL, "Что означает ETL? Коротко.", None);
        let second = request(
            meeting,
            MODEL,
            "Что такое HTTP? Одно короткое предложение.",
            None,
        );
        let (warm, second) = timeout(Duration::from_secs(55), async {
            tokio::join!(warm, second)
        })
        .await
        .unwrap();
        assert!(warm.unwrap().to_lowercase().contains("etl"));
        assert!(second.unwrap().to_lowercase().contains("http"));
        println!("Warm parallel pair in {:?}", start.elapsed());
        select(meeting, false);
        let tx = SERVICE.lock().unwrap().as_ref().unwrap().clone();
        assert!(
            !tx.is_closed(),
            "the server should remain available for subsequent turns"
        );
        timeout(IDLE + Duration::from_secs(3), tx.closed())
            .await
            .expect("idle server did not exit");
        shutdown();
    }
}
