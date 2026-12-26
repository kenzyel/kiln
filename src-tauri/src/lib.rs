pub mod agent;
pub mod benchmark;
pub mod character_trainer;
pub mod chat;
pub mod chat_import;
pub mod computer;
mod pandu;
mod chat_window;
mod window_label;
mod chat_icon;
mod chat_scope;
pub mod db;
pub mod engine;
pub mod github_skills;
pub mod hardware;
pub mod local_api;
pub mod mcp;
pub mod media;
mod film;
pub mod pty;
pub mod remote;
pub mod voice;
pub mod watchers;
pub mod workflow;
pub mod workspace;

use agent::{AgentRuntime, McpToolBridge};
use benchmark::CompareCancelManager;
use character_trainer::CharacterTrainerSupervisor;
use chat::ChatStreamManager;
use db::{
    AgentChangeRecord, AgentSkillRecord, AllowedCommandRecord, BenchmarkRunRecord,
    ChatBackupRestoreSummary, CreateThreadInput, Database, InsertAgentChangeInput,
    InsertBenchmarkRunInput, InsertMessageInput, LocalModelRecord, McpServerInput,
    McpServerRecord, MemoryRecord, MessageRecord, PersonaInput, PersonaRecord, SubAgentRecord,
    ThreadRecord, UpsertAgentSkillInput, UpsertMemoryInput, UpsertSubAgentInput,
    UpsertWatcherInput, WatcherRecord, WorkspaceRecord,
};
use engine::EngineSupervisor;
use hardware::{GpuDeviceOption, HardwareTelemetry};
use local_api::LocalApiServer;
use mcp::McpManager;
use media::ComfyUiSupervisor;
use pty::{PtyManager, PtyOutputEvent};
use remote::RemoteAccessServer;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use voice::VoiceSupervisor;
use watchers::WatcherScheduler;

/// Extension seam for v2 local media generation engines (e.g. ComfyUI).
pub trait MediaEngine: Send + Sync {}

#[tauri::command]
fn ping() -> String {
    "pong".to_string()
}

#[tauri::command]
async fn get_hardware_telemetry() -> HardwareTelemetry {
    tauri::async_runtime::spawn_blocking(hardware::probe_hardware)
        .await
        .unwrap_or_else(|_| hardware::probe_hardware())
}

#[tauri::command]
async fn list_gpu_devices() -> Vec<GpuDeviceOption> {
    tauri::async_runtime::spawn_blocking(hardware::list_gpu_devices)
        .await
        .unwrap_or_else(|_| hardware::list_gpu_devices())
}

#[tauri::command]
fn db_export_chat_backup(db: State<'_, Database>) -> Result<String, String> {
    db.export_chat_backup()
}

#[tauri::command]
fn db_restore_chat_backup(
    db: State<'_, Database>,
    json_text: String,
) -> Result<ChatBackupRestoreSummary, String> {
    db.restore_chat_backup(&json_text)
}

#[tauri::command]
fn db_get_setting(db: State<'_, Database>, key: String) -> Result<Option<String>, String> {
    db.get_setting(&key)
}

#[tauri::command]
fn db_set_setting(db: State<'_, Database>, key: String, value: String) -> Result<(), String> {
    db.set_setting(&key, &value)
}

#[tauri::command]
fn db_list_personas(db: State<'_, Database>) -> Result<Vec<PersonaRecord>, String> {
    db.list_personas()
}

#[tauri::command]
fn db_upsert_persona(
    db: State<'_, Database>,
    persona: PersonaInput,
) -> Result<PersonaRecord, String> {
    db.upsert_persona(persona)
}

#[tauri::command]
fn db_delete_persona(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_persona(&id)
}

#[tauri::command]
fn db_list_threads(db: State<'_, Database>) -> Result<Vec<ThreadRecord>, String> {
    db.list_threads()
}

#[tauri::command]
fn db_list_chat_projects(db: State<'_, Database>) -> Result<Vec<db::ChatProject>, String> {
    db.list_chat_projects()
}

#[tauri::command]
fn db_save_chat_project(db: State<'_, Database>, id: Option<String>, name: String) -> Result<db::ChatProject, String> {
    db.save_chat_project(id, &name)
}

#[tauri::command]
fn db_delete_chat_project(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_chat_project(&id)
}

#[tauri::command]
fn db_move_thread(db: State<'_, Database>, id: String, project_id: Option<String>) -> Result<(), String> {
    db.move_thread(&id, project_id.as_deref())
}

#[tauri::command]
fn db_create_thread(
    db: State<'_, Database>,
    input: CreateThreadInput,
) -> Result<ThreadRecord, String> {
    db.create_thread(input)
}

#[tauri::command]
fn db_rename_thread(db: State<'_, Database>, id: String, title: String) -> Result<(), String> {
    db.rename_thread(&id, &title)
}

#[tauri::command]
fn db_update_thread_persona(
    db: State<'_, Database>,
    id: String,
    persona_id: Option<String>,
) -> Result<(), String> {
    db.update_thread_persona(&id, persona_id.as_deref())
}

#[tauri::command]
fn db_delete_thread(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_thread(&id)
}

#[tauri::command]
fn db_fork_thread_at_message(
    db: State<'_, Database>,
    thread_id: String,
    message_id: String,
) -> Result<ThreadRecord, String> {
    db.fork_thread_at_message(&thread_id, &message_id)
}

#[tauri::command]
fn db_list_messages(
    db: State<'_, Database>,
    thread_id: String,
) -> Result<Vec<MessageRecord>, String> {
    db.list_messages(&thread_id)
}

#[tauri::command]
fn db_add_message(
    db: State<'_, Database>,
    input: InsertMessageInput,
) -> Result<MessageRecord, String> {
    db.insert_message(input)
}

#[tauri::command]
fn db_list_workspaces(db: State<'_, Database>) -> Result<Vec<WorkspaceRecord>, String> {
    db.list_workspaces()
}

#[tauri::command]
fn db_list_mcp_servers(db: State<'_, Database>) -> Result<Vec<McpServerRecord>, String> {
    db.list_mcp_servers()
}

#[tauri::command]
fn db_upsert_mcp_server(
    db: State<'_, Database>,
    server: McpServerInput,
) -> Result<McpServerRecord, String> {
    db.upsert_mcp_server(server)
}

#[tauri::command]
fn db_delete_mcp_server(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_mcp_server(&id)
}

#[tauri::command]
fn db_list_local_models(app: tauri::AppHandle, db: State<'_, Database>) -> Result<Vec<LocalModelRecord>, String> {
    engine::installed_with_imports(&app,&db)
}

#[tauri::command]
fn db_list_memories(db: State<'_, Database>) -> Result<Vec<MemoryRecord>, String> {
    db.list_memories()
}

#[tauri::command]
fn db_upsert_memory(
    db: State<'_, Database>,
    input: UpsertMemoryInput,
) -> Result<MemoryRecord, String> {
    db.upsert_memory(input)
}

#[tauri::command]
fn db_delete_memory(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_memory(&id)
}

#[tauri::command]
fn db_list_allowed_commands(db: State<'_, Database>) -> Result<Vec<AllowedCommandRecord>, String> {
    db.list_allowed_commands()
}

#[tauri::command]
fn db_add_allowed_command(
    db: State<'_, Database>,
    prefix: String,
) -> Result<AllowedCommandRecord, String> {
    db.add_allowed_command(&prefix)
}

#[tauri::command]
fn db_delete_allowed_command(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_allowed_command(&id)
}

#[tauri::command]
fn db_list_agent_changes(
    db: State<'_, Database>,
    workspace_path: Option<String>,
) -> Result<Vec<AgentChangeRecord>, String> {
    db.list_agent_changes(workspace_path.as_deref())
}

#[tauri::command]
fn db_insert_agent_change(
    db: State<'_, Database>,
    input: InsertAgentChangeInput,
) -> Result<AgentChangeRecord, String> {
    db.insert_agent_change(input)
}

#[tauri::command]
fn db_clear_agent_changes(
    db: State<'_, Database>,
    workspace_path: Option<String>,
) -> Result<(), String> {
    db.clear_agent_changes(workspace_path.as_deref())
}

#[tauri::command]
fn db_list_watchers(db: State<'_, Database>) -> Result<Vec<WatcherRecord>, String> {
    db.list_watchers()
}

#[tauri::command]
fn db_upsert_watcher(
    db: State<'_, Database>,
    input: UpsertWatcherInput,
) -> Result<WatcherRecord, String> {
    db.upsert_watcher(input)
}

#[tauri::command]
fn db_delete_watcher(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_watcher(&id)
}

#[tauri::command]
fn db_update_watcher_run(
    db: State<'_, Database>,
    id: String,
    output: String,
) -> Result<(), String> {
    db.update_watcher_run(&id, &output)
}

#[tauri::command]
fn db_list_agent_skills(db: State<'_, Database>) -> Result<Vec<AgentSkillRecord>, String> {
    db.list_agent_skills()
}

#[tauri::command]
fn db_upsert_agent_skill(
    db: State<'_, Database>,
    input: UpsertAgentSkillInput,
) -> Result<AgentSkillRecord, String> {
    db.upsert_agent_skill(input)
}

#[tauri::command]
fn db_delete_agent_skill(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_agent_skill(&id)
}

#[tauri::command]
fn db_list_sub_agents(db: State<'_, Database>) -> Result<Vec<SubAgentRecord>, String> {
    db.list_sub_agents()
}

#[tauri::command]
fn db_upsert_sub_agent(
    db: State<'_, Database>,
    input: UpsertSubAgentInput,
) -> Result<SubAgentRecord, String> {
    db.upsert_sub_agent(input)
}

#[tauri::command]
fn db_delete_sub_agent(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_sub_agent(&id)
}

#[tauri::command]
fn db_list_benchmark_runs(db: State<'_, Database>) -> Result<Vec<BenchmarkRunRecord>, String> {
    db.list_benchmark_runs()
}

#[tauri::command]
fn db_insert_benchmark_run(
    db: State<'_, Database>,
    input: InsertBenchmarkRunInput,
) -> Result<BenchmarkRunRecord, String> {
    db.insert_benchmark_run(input)
}

#[tauri::command]
fn db_delete_benchmark_run(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_benchmark_run(&id)
}

fn reset_agent_settings_impl(db: &Database) -> Result<(), String> {
    for key in [
        "agent_permission_policy",
        "search_provider",
        "search_provider_url",
        "coding_agent_max_turns",
        "computer_control_enabled",
        "computer_control_allowed_apps",
    ] {
        db.delete_setting(key)?;
    }
    db.clear_allowed_commands()?;
    Ok(())
}

fn reset_all_settings_safe_impl(db: &Database) -> Result<(), String> {
    db.clear_settings()?;
    db.clear_allowed_commands()?;
    Ok(())
}

#[tauri::command]
fn reset_agent_settings_to_defaults(db: State<'_, Database>) -> Result<(), String> {
    reset_agent_settings_impl(&db)
}

#[tauri::command]
fn reset_all_settings_safe(db: State<'_, Database>) -> Result<(), String> {
    reset_all_settings_safe_impl(&db)
}

#[tauri::command]
async fn test_search_provider(
    provider: String,
    url: Option<String>,
    query: Option<String>,
) -> Result<String, String> {
    let q = query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("kiln local ai");
    agent::execute_web_search(&provider, url.as_deref(), q).await
}

#[tauri::command]
fn load_kilnrules(workspace_root: String) -> Result<Option<String>, String> {
    workspace::load_kilnrules(std::path::Path::new(&workspace_root))
}

#[tauri::command]
fn pty_spawn(
    app: AppHandle,
    manager: State<'_, PtyManager>,
    cwd: String,
    cols: u16,
    rows: u16,
) -> Result<String, String> {
    let app_handle = app.clone();
    manager.spawn_session(std::path::Path::new(&cwd), cols, rows, move |session_id, data| {
        let _ = app_handle.emit("pty-output", PtyOutputEvent { session_id, data });
    })
}

#[tauri::command]
fn pty_write(
    manager: State<'_, PtyManager>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    manager.write_input(&session_id, &data)
}

#[tauri::command]
fn pty_resize(
    manager: State<'_, PtyManager>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    manager.resize_session(&session_id, cols, rows)
}

#[tauri::command]
fn pty_kill(manager: State<'_, PtyManager>, session_id: String) -> Result<(), String> {
    manager.kill_session(&session_id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            let db_path = app_data_dir.join("kiln.db");
            let database = Database::open(&db_path).map_err(std::io::Error::other)?;
            let remote_server = RemoteAccessServer::new();
            let _ = remote_server.load_preferences_from_db(&database);
            app.manage(database);
            app.manage(pandu::Sessions::default());
            app.manage(EngineSupervisor::new());
            app.manage(ComfyUiSupervisor::new(app_data_dir.clone()));
            app.manage(CharacterTrainerSupervisor::new(app_data_dir.clone()));
            app.manage(VoiceSupervisor::new(app_data_dir));
            app.manage(ChatStreamManager::new());
            app.manage(CompareCancelManager::new());
            app.manage(PtyManager::new());
            let mcp_manager = Arc::new(McpManager::new());
            let mcp_bridge: Arc<dyn McpToolBridge> = Arc::clone(&mcp_manager) as Arc<dyn McpToolBridge>;
            app.manage(mcp_manager);
            app.manage(AgentRuntime::with_mcp_bridge(mcp_bridge));
            app.manage(LocalApiServer::new());
            app.manage(remote_server);
            let watcher_scheduler = WatcherScheduler::new();
            watcher_scheduler.start(app.handle().clone());
            app.manage(watcher_scheduler);
            Ok(())
        })
        .on_window_event(|win,event| {
            if matches!(event,tauri::WindowEvent::Destroyed) {
                if win.label()=="pandu" { win.state::<pandu::Sessions>().close(); }
                if win.label()=="main" {
                    if let Some(panel)=win.get_webview_window("pandu"){ let _=panel.destroy(); }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            pandu::google_stt, pandu::google_audio, pandu::google_stop, pandu::pandu_prepare, pandu::open_pandu, pandu::pandu_resize,
            ping,
            get_hardware_telemetry,
            list_gpu_devices,
            db_export_chat_backup,
            db_restore_chat_backup,
            db_get_setting,
            db_set_setting,
            db_list_personas,
            db_upsert_persona,
            db_delete_persona,
            db_list_threads,
            db_create_thread,
            db_rename_thread,
            db_list_chat_projects,
            db_save_chat_project,
            db_delete_chat_project,
            db_move_thread,
            db_update_thread_persona,
            db_delete_thread,
            db_fork_thread_at_message,
            db_list_messages,
            db_add_message,
            db_list_workspaces,
            db_list_mcp_servers,
            db_upsert_mcp_server,
            db_delete_mcp_server,
            db_list_local_models,
            db_list_memories,
            db_upsert_memory,
            db_delete_memory,
            db_list_allowed_commands,
            db_add_allowed_command,
            db_delete_allowed_command,
            db_list_agent_changes,
            db_insert_agent_change,
            db_clear_agent_changes,
            db_list_watchers,
            db_upsert_watcher,
            db_delete_watcher,
            db_update_watcher_run,
            db_list_agent_skills,
            db_upsert_agent_skill,
            db_delete_agent_skill,
            db_list_sub_agents,
            db_upsert_sub_agent,
            db_delete_sub_agent,
            db_list_benchmark_runs,
            db_insert_benchmark_run,
            db_delete_benchmark_run,
            benchmark::run_compare_prompt,
            benchmark::cancel_compare_prompt,
            benchmark::run_model_benchmark,
            reset_agent_settings_to_defaults,
            reset_all_settings_safe,
            test_search_provider,
            watchers::run_watcher_now,
            engine::detect_engines,
            engine::local_chat_engine,
            engine::get_model_catalog,
            engine::get_kiln_engine_status,
            engine::studio_translate_prompt,
            engine::install_kiln_engine,
            engine::load_local_gguf,
            engine::unload_kiln_engine,
            engine::download_gguf_model,
            engine::cancel_model_download,
            engine::pull_ollama_model,
            engine::delete_installed_model,
            engine::resolve_hf_gguf_files,
            engine::hugging_face::search_hf_models,
            engine::download_custom_hf_gguf,
            engine::import_local_gguf_file,
            engine::list_custom_providers,
            engine::save_custom_provider,
            engine::delete_custom_provider,
            engine::list_unused_models,
            engine::get_storage_info,
            chat::list_api_models,
            chat::send_chat_message,
            chat::stop_chat_stream,
            chat::attach_document_to_thread,
            chat::list_thread_documents,
            chat::save_artifact_to_file,
            chat_import::import_chats_json,
            load_kilnrules,
            workspace::list_workspace_tree,
            workspace::read_workspace_file,
            workspace::write_workspace_file,
            workspace::load_kilnrules_cmd,
            workspace::compute_file_diff,
            workspace::apply_file_hunks,
            workspace::workspace_search_text,
            workspace::workspace_git_status,
            workspace::pick_workspace_folder,
            workspace::create_workspace_file,
            workspace::create_workspace_folder,
            workspace::rename_workspace_entry,
            workspace::delete_workspace_entry,
            workspace::workspace_git_file_log,
            workspace::workspace_git_file_diff,
            pty_spawn,
            pty_write,
            pty_resize,
            pty_kill,
            pandu::pandu_run, pandu::pandu_stop,
            chat_window::chat_windows,
            agent::validate_chat_folder,
            agent::start_agent_run,
            agent::resolve_permission,
            agent::cancel_agent_run,
            computer::computer_get_status,
            computer::computer_set_enabled,
            computer::computer_set_allowed_apps,
            computer::computer_capture_screenshot,
            computer::computer_execute_action,
            mcp::mcp_test_and_connect,
            mcp::mcp_disconnect,
            mcp::mcp_list_tools,
            github_skills::github_inspect_repo,
            github_skills::github_install_skill,
            github_skills::github_install_mcp_plugin,
            local_api::local_api_status,
            local_api::local_api_start,
            local_api::local_api_stop,
            local_api::export_all_chats_json,
            local_api::open_data_folder,
            local_api::clear_all_history,
            media::comfy_get_status,
            media::comfy_install_portable,
            media::comfy_start,
            media::comfy_stop,
            media::comfy_free_vram,
            media::studio_get_media_catalog,
            media::studio_list_generations,
            media::studio_list_characters,
            media::studio_get_storage_dir,
            media::studio_set_storage_dir,
            media::studio_generate,
            film::studio_story_plan,
            film::studio_product_photo,
            film::studio_save_board,
            film::studio_story_frame,
            film::studio_story_export,
            media::studio_cancel_job,
            media::studio_check_lane_nodes,
            media::studio_install_custom_node,
            media::list_comfyui_node_packs,
            media::studio_download_model_bundle,
            media::studio_cancel_media_download,
            media::studio_delete_media_bundle,
            media::studio_scan_loras,
            media::studio_check_lora_link,
            media::studio_search_civitai_loras,
            media::studio_download_lora,
            media::studio_delete_generation,
            media::studio_open_outputs_folder,
            media::studio_pick_image_file,
            character_trainer::studio_start_character_training,
            character_trainer::studio_cancel_character_training,
            character_trainer::studio_delete_character,
            voice::voice_get_preferences,
            voice::voice_save_preferences,
            voice::voice_get_status,
            voice::voice_set_profile,
            voice::voice_install_runtime,
            voice::pandu_voice_ready,
            voice::voice_transcribe_wav,
            voice::voice_synthesize_speech,
            remote::remote_get_preferences,
            remote::remote_save_preferences,
            remote::remote_get_status,
            remote::remote_start,
            remote::remote_stop,
            remote::remote_rotate_passcode,
            remote::remote_revoke_device,
            remote::remote_start_tunnel,
            remote::remote_stop_tunnel,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Kiln");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            app_handle.state::<pandu::Sessions>().close();
            if let Some(watchers) = app_handle.try_state::<WatcherScheduler>() {
                watchers.shutdown();
            }
            if let Some(agent_runtime) = app_handle.try_state::<AgentRuntime>() {
                agent_runtime.cancel_all();
            }
            if let Some(mcp_manager) = app_handle.try_state::<Arc<McpManager>>() {
                mcp_manager.disconnect_all();
            }
            if let Some(local_api) = app_handle.try_state::<LocalApiServer>() {
                local_api.stop_sync();
            }
            if let Some(remote_server) = app_handle.try_state::<RemoteAccessServer>() {
                remote_server.stop_sync();
            }
            if let Some(pty_manager) = app_handle.try_state::<PtyManager>() {
                pty_manager.kill_all();
            }
            if let Some(streams) = app_handle.try_state::<ChatStreamManager>() {
                streams.cancel_all();
            }
            if let Some(compare) = app_handle.try_state::<CompareCancelManager>() {
                compare.cancel_all();
            }
            if let Some(supervisor) = app_handle.try_state::<EngineSupervisor>() {
                supervisor.shutdown_all();
            }
            if let Some(comfy) = app_handle.try_state::<ComfyUiSupervisor>() {
                comfy.shutdown();
            }
            if let Some(trainer) = app_handle.try_state::<CharacterTrainerSupervisor>() {
                trainer.shutdown();
            }
            if let Some(voice) = app_handle.try_state::<VoiceSupervisor>() {
                voice.shutdown();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_safe_resets_preserve_user_data() {
        let db = Database::open_in_memory().expect("open in-memory db");
        db.set_setting("search_provider", "duckduckgo").unwrap();
        db.set_setting("theme", "dark").unwrap();
        db.add_allowed_command("cargo test").unwrap();
        db.upsert_memory(UpsertMemoryInput {
            id: None,
            content: "Keep me".to_string(),
            category: "general".to_string(),
            enabled: true,
        })
        .unwrap();
        db.upsert_agent_skill(UpsertAgentSkillInput {
            id: None,
            name: "Keep skill".to_string(),
            description: "Desc".to_string(),
            content: "Body".to_string(),
            enabled: true,
        })
        .unwrap();

        reset_agent_settings_impl(&db).expect("reset agent settings");
        assert_eq!(db.get_setting("search_provider").unwrap(), None);
        assert_eq!(db.get_setting("theme").unwrap(), Some("dark".to_string()));
        assert!(db.list_allowed_commands().unwrap().is_empty());
        assert_eq!(db.list_memories().unwrap().len(), 1);
        assert_eq!(db.list_agent_skills().unwrap().len(), 1);

        db.add_allowed_command("git").unwrap();
        reset_all_settings_safe_impl(&db).expect("reset all settings safe");
        assert_eq!(db.get_setting("theme").unwrap(), None);
        assert!(db.list_allowed_commands().unwrap().is_empty());
        assert_eq!(db.list_memories().unwrap().len(), 1);
        assert_eq!(db.list_agent_skills().unwrap().len(), 1);
        assert_eq!(db.list_personas().unwrap().len(), 4);
    }
}
