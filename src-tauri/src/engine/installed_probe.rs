use super::*;

#[test]
fn context_limits() {
    assert_eq!(
        bounded_context(262144, 16861398400, 15987, Some(6144)),
        4096
    );
    assert_eq!(bounded_context(2048, 105454432, 15987, Some(6144)), 2048);
    assert_eq!(
        bounded_context(262144, 105454432, 65536, Some(24576)),
        262144
    );
}

#[test]
#[ignore = "Uses the installed GGUFs and real Tauri runtime, no UI input"]
fn installed_gguf_live() {
    let mut ctx = tauri::generate_context!();
    ctx.config_mut().app.windows.clear();
    let app=tauri::Builder::default().any_thread().setup(|app|{
 let dir=app.path().app_data_dir()?;
 let db=Database::open_in_memory().unwrap();
 let source=rusqlite::Connection::open_with_flags(dir.join("kiln.db"),rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
 let mut stmt=source.prepare("SELECT id,name,engine,file_path,mmproj_path,size_bytes,supports_vision,supports_native_tools,is_uncensored FROM local_models WHERE engine='kilnEngine' ORDER BY size_bytes")?;
 for row in stmt.query_map([],|r|Ok(LocalModelInput{id:Some(r.get(0)?),name:r.get(1)?,engine:r.get(2)?,file_path:r.get(3)?,mmproj_path:r.get(4)?,size_bytes:r.get(5)?,supports_vision:r.get(6)?,supports_native_tools:r.get(7)?,is_uncensored:r.get(8)?}))?{db.upsert_local_model(row?).unwrap();}
 for key in ["kiln_engine_ctx_size","kiln_engine_gpu_layers","kiln_engine_threads","kiln_engine_flash_attn"]{
 if let Ok(v)=source.query_row("SELECT value FROM settings WHERE key=?1",[key],|r|r.get::<_,String>(0)){db.set_setting(key,&v).unwrap();}
 }
 app.manage(db);app.manage(EngineSupervisor::new());
 let h=app.handle().clone();
 tauri::async_runtime::spawn(async move{
 let result=exercise(&h).await;
 h.state::<EngineSupervisor>().stop_server();
 println!("Result: {result:?}");
 h.exit(if result.is_ok(){0}else{1});
 });
 Ok(())
 }).build(ctx).unwrap();
    assert_eq!(app.run_return(|_, _| {}), 0);
}
async fn exercise(h: &AppHandle) -> Result<(), String> {
    let models = h.state::<Database>().list_local_models()?;
    if models.is_empty() {
        return Err("no GGUF".into());
    }
    for m in models.iter().rev() {
        let start = Instant::now();
        println!("Loading {}", m.name);
        let e = load_local_gguf(h.clone(), h.state(), h.state(), m.id.clone()).await?;
        println!(
            "Ready {:?}, ctx {:?}",
            start.elapsed(),
            h.state::<EngineSupervisor>().loaded_ctx_size()
        );
        let reused = ensure_kiln_engine_running(
            h,
            &h.state::<Database>(),
            &h.state::<EngineSupervisor>(),
            Some(&m.id),
            Some(262144),
        )
        .await?;
        if reused != e.base_url {
            return Err("unexpected server restart".into());
        }
        println!("Verified reuse {}", m.name);
        let response=reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(150)).build().unwrap()
 .post(format!("{}/chat/completions",e.base_url)).json(&serde_json::json!({"model":m.name,"messages":[{"role":"user","content":"Reply with the word Hello."}],"max_tokens":12,"temperature":0,"chat_template_kwargs":{"enable_thinking":false}})).send().await.map_err(|e|e.to_string())?;
        let json: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;
        let text = json["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or_default();
        println!("{} => {text:?}", m.name);
        if text.trim().is_empty() {
            return Err(json.to_string());
        }
    }
    Ok(())
}
#[test]
#[ignore="Requires local Ollama with Qwen3"]
fn indonesian_dialogue(){
 let mut ctx=tauri::generate_context!();
 ctx.config_mut().app.windows.clear();
 let app=tauri::Builder::default().any_thread().setup(|app|{
 app.manage(Database::open_in_memory().unwrap());
 app.manage(EngineSupervisor::new());
 app.manage(crate::chat::ChatStreamManager::new());
 let h=app.handle().clone();
 tauri::async_runtime::spawn(async move{
 let r=dialogue(&h).await;
 println!("result {r:?}");
 h.exit(i32::from(r.is_err()));
 });
 Ok(())
 }).build(ctx).unwrap();
 assert_eq!(app.run_return(|_,_|{}),0);
}
async fn dialogue(h:&AppHandle)->Result<(),String>{
 let thread=h.state::<Database>().create_thread(crate::db::CreateThreadInput{title:"New Chat".into(),mode:"chat".into(),workspace_id:None,model_id:None,persona_id:None})?;
 for question in ["halo","Aku punya dua kucing, Moka dan Sari. Moka suka tidur, Sari suka main bola. Siapa yang lebih aktif?","Kalau yang suka tidur namanya siapa? Jawab satu kata."]{
 let req=crate::chat::ChatRequest{thread_id:thread.id.clone(),content:question.into(),model_id:"qwen3:4b".into(),engine:"ollama".into(),base_url:None,persona_id:None,images:vec![],context_length:Some(4096),thinking_enabled:Some(false),temperature:Some(0.5),top_p:Some(0.9)};
 let answer=crate::chat::send_chat_message(h.clone(),h.state(),h.state(),h.state(),req).await?.ok_or("empty")?.content;
 println!("{question} => {answer}");
 if answer.trim().is_empty()||answer.len()>600||(question.starts_with("Aku")&&!answer.contains("Sari"))||(question.starts_with("Kalau")&&!answer.contains("Moka")){return Err(answer)}
 }
 Ok(())
}
