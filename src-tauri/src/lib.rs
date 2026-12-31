// Webbee — Tauri v2 Unified Core Library (Desktop + iOS + Android)

pub mod chat_files;
pub mod gateway;
pub mod http_proxy;
pub mod hub_events;
pub mod keychain;
pub mod local_db;
pub mod local_db_v2;
pub mod media_cache;
pub mod mobile_bridge;
pub mod rooms;
pub mod settings_store;

#[cfg(desktop)]
pub mod agent;
#[cfg(desktop)]
pub mod jobs;
#[cfg(desktop)]
pub mod device_key;
#[cfg(desktop)]
pub mod lifecycle;
#[cfg(desktop)]
pub mod cache_store;
#[cfg(desktop)]
pub mod byollm;
#[cfg(desktop)]
pub mod desktop;
#[cfg(desktop)]
pub mod desktop_browser;
#[cfg(desktop)]
pub mod gpu_profile;
#[cfg(desktop)]
pub mod macos_notifications;
#[cfg(desktop)]
pub mod macos_window;
#[cfg(desktop)]
pub mod mcp;
#[cfg(desktop)]
pub mod os_access;
#[cfg(desktop)]
pub mod pty;
#[cfg(desktop)]
pub mod tray;
#[cfg(desktop)]
pub mod updater;
#[cfg(desktop)]
pub mod workspace;
#[cfg(desktop)]
pub mod tools_runner;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! Welcome to Webbee 🐝", name)
}

#[cfg(desktop)]
pub fn run() {
    gpu_profile::apply_startup_gpu_optimizations();
    desktop::apply_linux_runtime_optimizations();
    desktop::ensure_linux_desktop_identity();

    tauri::Builder::default()
        // one running copy per computer account, registered first (owner 12-13: Linux showed two tray icons - a
        // second launch started a second app; macOS keeps one copy by itself): a second launch shows the running
        // window and ends
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            lifecycle::show_main(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            http_proxy::gateway_http_request,
            mobile_bridge::open_external_url,
            mobile_bridge::update_live_activity,
            mobile_bridge::end_live_activity,
            desktop::get_desktop_info,
            desktop::get_system_resources,
            desktop::open_desktop_tools,
            desktop::toggle_desktop_tools,
            desktop::open_offline_fallback,
            desktop::send_os_notification,
            desktop_browser::desktop_browser_open,
            desktop_browser::desktop_browser_set_bounds,
            desktop_browser::desktop_browser_navigate,
            desktop_browser::desktop_browser_nav_action,
            desktop_browser::desktop_browser_hide,
            desktop_browser::desktop_browser_close,
            desktop_browser::desktop_browser_read_page,
            macos_notifications::take_pending_notification_click,
            macos_window::get_macos_window_chrome,
            keychain::get_session_summary,
            keychain::save_credentials,
            keychain::clear_credentials,
            local_db::local_db_bootstrap,
            local_db::local_db_wipe_current_user,
            local_db::local_db_list_conversations,
            local_db::local_db_upsert_conversations,
            local_db::local_db_patch_conversation,
            local_db::local_db_delete_conversation,
            local_db::local_db_mark_conversation_read,
            local_db::local_db_create_draft_conversation,
            local_db::local_db_promote_draft_conversation,
            local_db::local_db_list_messages,
            local_db::local_db_upsert_messages,
            local_db::local_db_reconcile_optimistic_message,
            local_db::local_db_set_message_optimistic_state,
            local_db::local_db_enqueue_outbox,
            local_db::local_db_list_outbox,
            local_db::local_db_bump_outbox_attempt,
            local_db::local_db_remove_outbox,
            local_db::local_db_replace_projects,
            local_db::local_db_list_projects,
            local_db::local_db_replace_shared_with_me,
            local_db::local_db_list_shared_with_me,
            local_db::local_db_replace_agents,
            local_db::local_db_replace_agents_for_category,
            local_db::local_db_upsert_agents,
            local_db::local_db_delete_agent,
            local_db::local_db_list_agents,
            local_db::local_db_replace_files_meta,
            local_db::local_db_list_files_meta,
            local_db::local_db_put_apps_cache,
            local_db::local_db_get_apps_cache,
            local_db::local_db_get_sync_cursor,
            local_db::local_db_set_sync_cursor,
            local_db::local_db_apply_conversation_event,
            local_db::local_db_apply_share_revoked,
            local_db::local_db_purge_revoked_conversation,
            local_db::local_db_message_bounds,
            local_db::local_db_search_messages_fts,
            local_db::local_db_kv_get,
            local_db::local_db_kv_get_many,
            local_db::local_db_kv_set,
            local_db::local_db_kv_delete,
            local_db::local_db_kv_list_prefix,
            local_db::local_db_get_balance_snapshot,
            local_db::local_db_upsert_balance_snapshot,
            media_cache::media_cache_stats,
            media_cache::media_cache_clear,
            media_cache::media_cache_set_paused,
            media_cache::media_cache_prefetch,
            byollm::start_openrouter_oauth_loopback,
            byollm::wait_openrouter_oauth_loopback,
            byollm::cancel_openrouter_oauth_loopback,
            tray::tray_refresh_byollm,
            tray::tray_set_security_state,
            tray::set_app_badge,
            tray::tray_set_tasks_state,
            tray::tray_set_remote_state,
            tray::tray_set_agents_state,
            lifecycle::app_quit_now,
            lifecycle::app_hide_main,
            lifecycle::app_quit_seen,
            device_key::device_key_public,
            device_key::device_key_sign_decision,
            device_key::device_key_sign_approve,
            device_key::device_key_register_proof,
            jobs::jobs_scan,
            jobs::jobs_mark_reported,
            jobs::jobs_cancel,
            jobs::jobs_log,
            jobs::jobs_forget,
            jobs::jobs_running_tools,
            tray::tray_set_servers_state,
            cache_store::cache_usage,
            cache_store::cache_clear,
            cache_store::cache_enforce,
            updater::get_update_status,
            updater::check_for_updates_now,
            updater::restart_to_update,
            updater::launch_update_plan,
            mcp::get_mcp_servers,
            mcp::save_mcp_servers,
            mcp::test_mcp_server,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            settings_store::get_desktop_settings,
            settings_store::save_desktop_settings,
            settings_store::reset_desktop_settings,
            workspace::workspace_list_projects,
            workspace::workspace_open_project,
            workspace::workspace_remove_project,
            workspace::workspace_pick_folder,
            os_access::get_os_file_access_status,
            os_access::open_os_file_access_settings,
            workspace::fs_list_dir,
            workspace::fs_read_file,
            workspace::fs_write_file,
            workspace::fs_search,
            workspace::git_status,
            workspace::git_diff,
            workspace::agent_changes,
            tools_runner::agent_tools_status,
            tools_runner::agent_tools_update,
            tools_runner::agent_held,
            tools_runner::agent_to_background,
            tools_runner::agent_stop_held,
            workspace::git_show_commit,
            workspace::git_log,
            rooms::list_rooms_and_conversations,
            rooms::get_conversation_messages,
            rooms::get_conversation_messages_page,
            rooms::create_conversation,
            rooms::chat_send_message,
            chat_files::files_upload_bytes,
            chat_files::files_upload_local_path,
            chat_files::files_list,
            chat_files::files_get,
            chat_files::files_get_content,
            chat_files::files_signed_url,
            chat_files::files_delete,
            rooms::chat_poll_turn_live,
            rooms::chat_stop_turn,
            rooms::chat_get_messages,
            rooms::chat_start_turn_stream,
            rooms::chat_stop_turn_stream,
            rooms::conversation_events_start,
            rooms::conversation_events_stop,
            rooms::agent_start_session_stream,
            rooms::agent_stop_session_stream,
            hub_events::hub_events_start,
            hub_events::hub_events_stop,
            rooms::activate_conversation,
            rooms::rename_conversation,
            rooms::update_conversation,
            rooms::delete_conversation,
            rooms::delete_my_account,
            rooms::list_chat_projects,
            rooms::create_chat_project,
            rooms::update_chat_project,
            rooms::delete_chat_project,
            rooms::list_shares,
            rooms::create_share,
            rooms::update_share,
            rooms::delete_share,
            rooms::list_agencies,
            rooms::list_roles,
            rooms::get_cloud_user_settings,
            rooms::update_cloud_user_settings,
            rooms::get_agents_room,
            rooms::get_agents_boards,
            rooms::save_agents_boards,
            rooms::voice_list_voices,
            rooms::voice_get_reply_pref,
            rooms::voice_set_reply_pref,
            rooms::voice_transcribe_audio,
            rooms::voice_speak,
            rooms::telegram_connector_status,
            rooms::telegram_connector_link,
            rooms::telegram_connector_unlink,
            rooms::list_automations,
            rooms::pause_automation,
            rooms::resume_automation,
            rooms::delete_automation,
            rooms::list_installed_extensions,
            rooms::toggle_extension_enabled,
            rooms::list_marketplace_apps,
            rooms::install_marketplace_app,
            rooms::uninstall_marketplace_app,
            rooms::call_extension_action,
            rooms::call_extension_batch,
            rooms::call_extension_batch_stream,
            rooms::get_orchestra_rooms,
            rooms::get_orchestra_session_rooms,
            rooms::act_orchestra_room,
            agent::register_agent_session,
            agent::start_agent_turn,
            agent::attach_agent_session,
            agent::start_idle_poller,
            agent::stop_idle_poller,
            agent::respond_agent_confirm,
            agent::stop_agent_turn,
            agent::set_agent_mode,
            agent::set_agent_tier,
            agent::set_agent_session_label,
            agent::get_agent_memory_policy,
            agent::update_agent_memory_policy,
        ])
        .setup(|app| {
            keychain::set_app_handle(app.handle().clone());
            // the old on-device "local LLM" setting (metadata only) is gone with its mode (owner 12-13)
            if let Some(home) = dirs::home_dir() {
                let _ = std::fs::remove_file(home.join(".imperal").join("desktop-byollm.json"));
            }
            desktop::create_main_panel_window(app)?;
            macos_notifications::init(app.handle().clone());
            if let Err(err) = tray::setup_tray(app) {
                eprintln!("[tray] setup failed (non-fatal): {}", err);
            }
            updater::start_mandatory_background_updater(app.handle().clone());
            // the agent's tools (webbee) install and update themselves: on launch and while the app runs (owner 12-14)
            tools_runner::start_background_update(app.handle().clone());
            cache_store::start_background_enforcer();
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building webbee-code-desktop")
        .run(|app, event| match event {
            // any quit the person has not confirmed yet is held: the window asks first (owner 12-13)
            tauri::RunEvent::ExitRequested { api, .. } => {
                if !lifecycle::exit_allowed() {
                    api.prevent_exit();
                    lifecycle::ask_to_quit(app);
                }
            }
            // the Dock icon brings the hidden window back
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => lifecycle::show_main(app),
            _ => {}
        });
}

#[cfg(mobile)]
#[tauri::mobile_entry_point]
pub fn run() {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            http_proxy::gateway_http_request,
            mobile_bridge::open_external_url,
            mobile_bridge::get_desktop_info,
            mobile_bridge::update_live_activity,
            mobile_bridge::end_live_activity,
            keychain::get_session_summary,
            keychain::save_credentials,
            keychain::clear_credentials,
            local_db::local_db_bootstrap,
            local_db::local_db_wipe_current_user,
            local_db::local_db_list_conversations,
            local_db::local_db_upsert_conversations,
            local_db::local_db_patch_conversation,
            local_db::local_db_delete_conversation,
            local_db::local_db_mark_conversation_read,
            local_db::local_db_create_draft_conversation,
            local_db::local_db_promote_draft_conversation,
            local_db::local_db_list_messages,
            local_db::local_db_upsert_messages,
            local_db::local_db_reconcile_optimistic_message,
            local_db::local_db_set_message_optimistic_state,
            local_db::local_db_enqueue_outbox,
            local_db::local_db_list_outbox,
            local_db::local_db_bump_outbox_attempt,
            local_db::local_db_remove_outbox,
            local_db::local_db_replace_projects,
            local_db::local_db_list_projects,
            local_db::local_db_replace_shared_with_me,
            local_db::local_db_list_shared_with_me,
            local_db::local_db_replace_agents,
            local_db::local_db_replace_agents_for_category,
            local_db::local_db_upsert_agents,
            local_db::local_db_delete_agent,
            local_db::local_db_list_agents,
            local_db::local_db_replace_files_meta,
            local_db::local_db_list_files_meta,
            local_db::local_db_put_apps_cache,
            local_db::local_db_get_apps_cache,
            local_db::local_db_get_sync_cursor,
            local_db::local_db_set_sync_cursor,
            local_db::local_db_apply_conversation_event,
            local_db::local_db_apply_share_revoked,
            local_db::local_db_purge_revoked_conversation,
            local_db::local_db_message_bounds,
            local_db::local_db_search_messages_fts,
            local_db::local_db_kv_get,
            local_db::local_db_kv_get_many,
            local_db::local_db_kv_set,
            local_db::local_db_kv_delete,
            local_db::local_db_kv_list_prefix,
            local_db::local_db_get_balance_snapshot,
            local_db::local_db_upsert_balance_snapshot,
            media_cache::media_cache_stats,
            media_cache::media_cache_clear,
            media_cache::media_cache_set_paused,
            media_cache::media_cache_prefetch,
            settings_store::get_desktop_settings,
            settings_store::save_desktop_settings,
            settings_store::reset_desktop_settings,
            rooms::list_rooms_and_conversations,
            rooms::get_conversation_messages,
            rooms::get_conversation_messages_page,
            rooms::create_conversation,
            rooms::chat_send_message,
            chat_files::files_upload_bytes,
            chat_files::files_upload_local_path,
            chat_files::files_list,
            chat_files::files_get,
            chat_files::files_get_content,
            chat_files::files_signed_url,
            chat_files::files_delete,
            rooms::chat_poll_turn_live,
            rooms::chat_stop_turn,
            rooms::chat_get_messages,
            rooms::chat_start_turn_stream,
            rooms::chat_stop_turn_stream,
            rooms::conversation_events_start,
            rooms::conversation_events_stop,
            rooms::agent_start_session_stream,
            rooms::agent_stop_session_stream,
            hub_events::hub_events_start,
            hub_events::hub_events_stop,
            rooms::activate_conversation,
            rooms::rename_conversation,
            rooms::update_conversation,
            rooms::delete_conversation,
            rooms::delete_my_account,
            rooms::list_chat_projects,
            rooms::create_chat_project,
            rooms::update_chat_project,
            rooms::delete_chat_project,
            rooms::list_shares,
            rooms::create_share,
            rooms::update_share,
            rooms::delete_share,
            rooms::list_agencies,
            rooms::list_roles,
            rooms::get_cloud_user_settings,
            rooms::update_cloud_user_settings,
            rooms::get_agents_room,
            rooms::get_agents_boards,
            rooms::save_agents_boards,
            rooms::voice_list_voices,
            rooms::voice_get_reply_pref,
            rooms::voice_set_reply_pref,
            rooms::voice_transcribe_audio,
            rooms::voice_speak,
            rooms::telegram_connector_status,
            rooms::telegram_connector_link,
            rooms::telegram_connector_unlink,
            rooms::list_automations,
            rooms::pause_automation,
            rooms::resume_automation,
            rooms::delete_automation,
            rooms::list_installed_extensions,
            rooms::toggle_extension_enabled,
            rooms::list_marketplace_apps,
            rooms::install_marketplace_app,
            rooms::uninstall_marketplace_app,
            rooms::call_extension_action,
            rooms::call_extension_batch,
            rooms::call_extension_batch_stream,
            rooms::get_orchestra_rooms,
            rooms::get_orchestra_session_rooms,
            rooms::act_orchestra_room,
        ])
        .setup(|app| {
            if let Ok(data_dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&data_dir);
                keychain::set_app_data_dir(data_dir.clone());
                local_db::set_app_data_dir(data_dir.clone());
                media_cache::set_app_data_dir(data_dir.clone());
                settings_store::set_app_data_dir(data_dir);
            }
            if app.get_webview_window("main").is_none() {
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .build()?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running webbee mobile");
}

#[cfg(test)]
mod gateway_contracts_test;
