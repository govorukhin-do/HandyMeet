#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_external_calls_by_default() {
        for url in ["http://localhost:11434/v1", "http://127.0.0.1:8080", "http://[::1]:5000"] {
            assert!(endpoint(url,false).is_ok());
        }
        for url in ["file:///C:/test", "http://localhost.example.com", "http://localhost@remote.org", "https://example.org/", "http://0.0.0.0:80"] {
            assert!(endpoint(url,false).is_err());
        }
        assert!(endpoint("http://example.org",true).is_err());
        assert!(endpoint("https://example.org",true).is_ok());
    }

    #[test]
    fn keep_original_once_and_allow_replay() {
        let dir = tempfile::tempdir().unwrap();
        let original = serde_json::json!({"kind":"transcript","utteranceId":19,"startMs":62500,"speaker":"Я","text":"онбординг","normalized":"Onboarding"});
        let root=dir.path();
        for _ in 0..2 {
            append(root,31,&original).unwrap();
            append(root,31,&serde_json::json!({"kind":"result","text":"пример"})).unwrap();
        }
        let lines = read(root,31).unwrap();
        assert_eq!(lines.lines().count(),3);
        let md=std::fs::read_to_string(root.join("31.md")).unwrap();
        assert_eq!(md.matches("онбординг").count(),1);
        assert!(md.contains("01:02") && !md.contains("Onboarding"));
        assert!(append(root,0,&original).is_err());
    }
}


use reqwest::{redirect::Policy, Url};
use serde_json::Value;
use std::{collections::{HashMap,HashSet}, fs::{self,OpenOptions}, io::Write, path::{Path,PathBuf}, sync::{LazyLock, Mutex}, time::Duration};

fn endpoint(raw: &str, external: bool) -> Result<Url,String> {
    let url=Url::parse(raw).map_err(|_|"Неверный адрес обработчика")?;
    let local=matches!(url.host_str(), Some("localhost"|"127.0.0.1"|"[::1]"));
    if (!local && !external) || !(url.scheme()=="https" || local && url.scheme()=="http")
        || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return Err("Адрес заблокирован. Для внешней обработки разрешите HTTPS в настройках шага.".into())
    }
    Ok(url)
}

#[tauri::command]
#[specta::specta]
pub async fn flow_request(url:String,body:Value,allow_external:bool,timeout_ms:u32)->Result<String,String>{
    if url=="http://127.0.0.1:12468/handymeet/assistant" {
        let id=body["meetingId"].as_i64().ok_or("Не указана встреча")?;
        return crate::provider::route(id,body,timeout_ms).await;
    }
    send_request(url,body,allow_external,timeout_ms).await
}
pub(crate) async fn send_request(url:String,body:Value,allow_external:bool,timeout_ms:u32)->Result<String,String>{
    let dest=endpoint(&url,allow_external)?;
    #[cfg(windows)]
    if managed(&dest) {
        tauri::async_runtime::spawn_blocking(ensure_server).await.map_err(error)??;
    }
    // Never forward a local request via the system proxy or a 30x redirect.
    let client=reqwest::Client::builder().no_proxy().redirect(Policy::none())
        .timeout(Duration::from_millis(timeout_ms.clamp(250,120_000) as u64))
        .build().map_err(|_|"Не удалось подготовить запрос")?;
    let mut response=client.post(dest).json(&body).send().await
        .map_err(|e|if e.is_timeout() {"Превышено время ожидания ответа"} else {"Обработчик недоступен. Проверьте адрес и запущена ли модель."})?;
    if !response.status().is_success() {return Err(format!("Обработчик вернул HTTP {}",response.status().as_u16()))}
    let mut buf=Vec::new();
    while let Some(bytes)=response.chunk().await.map_err(|_|"Ответ прерван")? {
        if buf.len()+bytes.len()>1_048_576 {return Err("Ответ больше 1 МБ".into())}
        buf.extend_from_slice(&bytes);
    }
    String::from_utf8(buf).map_err(|_|"Ожидается текст UTF-8".into())
}

fn directory(app:&tauri::AppHandle)->Result<PathBuf,String>{
    let p=crate::portable::app_data_dir(app).map_err(error)?.join("Meetings");
    fs::create_dir_all(&p).map_err(error)?;
    Ok(p)
}
fn error(err:impl std::fmt::Display)->String{err.to_string()}

#[derive(Default)]
struct Journal {seen:HashMap<PathBuf,HashSet<i64>>,deleted:HashSet<PathBuf>}
static JOURNAL:LazyLock<Mutex<Journal>>=LazyLock::new(Default::default);
fn journal_path(root:&Path,id:i64)->Result<PathBuf,String>{
    if id<=0 { return Err("Неверный номер встречи".into()) }
    Ok(root.join(format!("{id}.jsonl")))
}
fn read(root:&Path,id:i64)->Result<String,String>{
    match fs::read_to_string(journal_path(root,id)?) {
        Ok(s)=>Ok(s),
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(String::new()),
        Err(e)=>Err(error(e))
    }
}
fn line(path:&Path, data:&str)->Result<(),String>{
    let mut out=OpenOptions::new().create(true).append(true).open(path).map_err(error)?;
    out.write_all(format!("{data}\n").as_bytes()).map_err(error)?;
    out.sync_data().map_err(error)
}
fn append(root:&Path,id:i64,entry:&Value)->Result<(),String>{
    let path=journal_path(root,id)?;
    let mut journal=JOURNAL.lock().map_err(error)?;
    if journal.deleted.contains(&path){return Err("Встреча удалена".into())}
    let is_text=entry["kind"]=="transcript";
    let uid=entry["utteranceId"].as_i64();
    if is_text{
        let key=uid.ok_or("Нет номера реплики")?;
        if !journal.seen.contains_key(&path){
            let ids=read(root,id)?.lines().filter_map(|s|serde_json::from_str::<Value>(s).ok())
                .filter(|v|v["kind"]=="transcript").filter_map(|v|v["utteranceId"].as_i64()).collect();
            journal.seen.insert(path.clone(),ids);
        }
        if journal.seen[&path].contains(&key){return Ok(())}
    }
    line(&path,&serde_json::to_string(entry).map_err(error)?)?;
    if is_text{
        if let (Some(ids),Some(key))=(journal.seen.get_mut(&path),uid){ids.insert(key);}
        let t=entry["startMs"].as_u64().unwrap_or(0)/1000;
        let who=entry["speaker"].as_str().unwrap_or("Участник");
        let text=entry["text"].as_str().unwrap_or_default();
        line(&path.with_extension("md"),&format!("**{:02}:{:02} · {who}**  \n{text}\n",t/60,t%60))?;
    }
    Ok(())
}
pub fn delete(app:&tauri::AppHandle,id:i64)->Result<(),String>{
    let path=journal_path(&directory(app)?,id)?;
    let mut journal=JOURNAL.lock().map_err(error)?;
    journal.deleted.insert(path.clone());
    journal.seen.remove(&path);
    for p in [path.with_extension("tasks.json"),path.with_extension("tasks.json.tmp"),path.with_extension("md"),path] {
        if let Err(e)=fs::remove_file(p){if e.kind()!=std::io::ErrorKind::NotFound{return Err(error(e))}}
    }
    Ok(())
}

#[tauri::command(async)]
#[specta::specta]
pub fn flow_append(app:tauri::AppHandle,meeting_id:i64,entry:Value)->Result<(),String>{
    append(&directory(&app)?,meeting_id,&entry)
}
#[tauri::command(async)]
#[specta::specta]
pub fn flow_read(app:tauri::AppHandle,meeting_id:i64)->Result<String,String>{
    let _guard=JOURNAL.lock().map_err(error)?;
    read(&directory(&app)?,meeting_id)
}
#[tauri::command]
#[specta::specta]
pub fn flow_folder(app:tauri::AppHandle)->Result<(),String>{
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_path(directory(&app)?.to_string_lossy(),None::<String>).map_err(error)
}


// Only this URL belongs to our subprocess. Other endpoints are never started by the app.
fn managed(url:&Url)->bool {
    url.as_str()=="http://127.0.0.1:12468/v1/chat/completions"
}

#[cfg(windows)]
static SERVER:Mutex<Option<std::process::Child>>=Mutex::new(None);
#[cfg(windows)]
fn ensure_server()->Result<(),String> {
    use std::process::{Command,Stdio};
    use std::os::windows::process::CommandExt;
    use std::net::{SocketAddr,TcpStream};
    let mut guard=SERVER.lock().map_err(error)?;
    let addr=SocketAddr::from(([127,0,0,1],12468));
    let ready=|| TcpStream::connect_timeout(&addr,Duration::from_millis(150)).is_ok();
    if let Some(child)=guard.as_mut(){
        if child.try_wait().map_err(error)?.is_none(){
            return if ready(){Ok(())}else{Err("Локальный обработчик ещё не готов".into())}
        }
        *guard=None;
    }
    if ready(){return Err("Порт 12468 занят другим приложением. Реплика не отправлена.".into())}
    let path=PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Папка Ollama не найдена")?)
        .join("Programs").join("Ollama").join("ollama.exe");
    let mut child=Command::new(path).arg("serve").env("OLLAMA_HOST","127.0.0.1:12468")
        .env("OLLAMA_KEEP_ALIVE","5m").env("OLLAMA_NO_CLOUD","1")
        .env("CUDA_VISIBLE_DEVICES","-1").env("ROCR_VISIBLE_DEVICES","-1").env("GGML_VK_VISIBLE_DEVICES","-1")
        .env("OLLAMA_NUM_PARALLEL","1").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .creation_flags(0x08000000).spawn().map_err(|_|"Ollama не найдена. Проверьте путь или выберите собственный адрес модели.")?;
    for _ in 0..60 {
        if child.try_wait().map_err(error)?.is_some(){return Err("Ollama завершилась при запуске".into())}
        if ready(){*guard=Some(child);return Ok(())}
        std::thread::sleep(Duration::from_millis(100));
    }
    let _=child.kill();
    let _=child.wait();
    Err("Сервер Ollama не запустился за 6 секунд".into())
}

pub fn shutdown(){
    #[cfg(windows)]
    if let Ok(mut server)=SERVER.lock(){
        if let Some(mut child)=server.take(){
            let _=child.kill();
            let _=child.wait();
        }
    }
}

#[cfg(test)]
#[test]
fn managed_model_only_for_its_dedicated_local_chat_endpoint() {
    assert!(managed(&endpoint("http://127.0.0.1:12468/v1/chat/completions",false).unwrap()));
    assert!(!managed(&endpoint("http://127.0.0.1:11434/v1/chat/completions",false).unwrap()));
    assert!(!managed(&endpoint("https://example.org:12468/v1/chat/completions",true).unwrap()));
    assert!(!managed(&endpoint("http://127.0.0.1:12468/other",false).unwrap()));
}
#[cfg(all(test, windows))]
#[test]
#[ignore = "explicit local Gemma smoke run"]
fn offline_gemma_smoke(){
    struct Cleanup;
    impl Drop for Cleanup {fn drop(&mut self){shutdown();}}
    let _cleanup=Cleanup;
    let value=serde_json::json!({"model":"gemma3:4b","temperature":0.15,"max_tokens":130,"stream":false,
        "messages":[{"role":"system","content":"Коротко объясни термин по-русски. Приведи один простой пример."},
                    {"role":"user","content":"Мы используем вебхуки для обработки платежей."}]});
    let response=tauri::async_runtime::block_on(flow_request(
        "http://127.0.0.1:12468/v1/chat/completions".into(),value,false,90000)).unwrap();
    let output:Value=serde_json::from_str(&response).unwrap();
    let text=output["choices"][0]["message"]["content"].as_str().unwrap();
    println!("Synthetic prompt answer: {}",text);
    assert!(text.chars().count()>25);
}

#[cfg(test)]
#[test]
fn portable_defaults_load_and_match_catalog() {
    let Ok(path)=std::env::var("HANDYMEET_PROFILE_TEST") else {return};
    let json:Value=serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let prefs:crate::settings::AppSettings=serde_json::from_value(json["settings"].clone()).unwrap();
    assert!(prefs.onboarding_completed);
    assert_eq!(prefs.app_language,"ru");
    assert_eq!(prefs.bindings["transcribe"].current_binding,"shift_left+space");
    assert!(crate::catalog::CATALOG.iter().any(|model|model.id==prefs.selected_model));
    assert!(!prefs.update_checks_enabled);
}
