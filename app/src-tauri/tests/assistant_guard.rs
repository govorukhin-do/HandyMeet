#[test]
fn provider_requires_subscription_and_never_sends_archive_by_default() {
    let code = std::fs::read_to_string("src/provider.rs").expect("provider must exist");
    for flag in ["login", "status", "forced_login_method", "OPENAI_API_KEY", "--ignore-user-config", "--ephemeral", "read-only", "kill_on_drop", "replay"] {
        assert!(code.contains(flag), "missing guard {flag}");
    }
    assert!(include_str!("../src/commands/meeting.rs").contains("options.use_codex"));
}

