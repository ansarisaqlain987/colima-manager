/// Whether an operation that just finished should raise a notification.
///
/// Notifications must be enabled and are only for a main window the user
/// cannot see. The window is either hidden (`visible == Some(false)`) or
/// minimized (`minimized == Some(true)`). If visibility cannot be determined,
/// no notification is shown.
pub fn should_notify_for_window_state(
    visible: Option<bool>,
    minimized: Option<bool>,
    notifications_enabled: bool,
) -> bool {
    notifications_enabled
        && matches!(
            (visible, minimized),
            (Some(false), _) | (Some(true), Some(true))
        )
}

/// Builds the notification title and body for a finished Colima operation.
///
/// The body deliberately omits command output and stderr; the app window holds
/// the details.
pub fn operation_notification(action: &str, profile: &str, success: bool) -> (String, String) {
    if success {
        (
            format!("Colima {action} finished"),
            format!("Profile \"{profile}\" — Colima {action} finished."),
        )
    } else {
        (
            format!("Colima {action} failed"),
            format!(
                "Profile \"{profile}\" — Colima {action} failed. Open Colima Manager for details."
            ),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notifies_only_when_the_window_is_hidden_or_minimized() {
        assert!(should_notify_for_window_state(
            Some(false),
            Some(false),
            true
        ));
        assert!(should_notify_for_window_state(Some(false), None, true));
        assert!(should_notify_for_window_state(
            Some(false),
            Some(true),
            true
        ));
        assert!(should_notify_for_window_state(Some(true), Some(true), true));
        assert!(!should_notify_for_window_state(
            Some(true),
            Some(false),
            true
        ));
        assert!(!should_notify_for_window_state(Some(true), None, true));
        assert!(!should_notify_for_window_state(None, None, true));
        assert!(!should_notify_for_window_state(None, Some(true), true));
    }

    #[test]
    fn disabled_notifications_suppress_every_window_state() {
        assert!(!should_notify_for_window_state(
            Some(false),
            Some(false),
            false
        ));
        assert!(!should_notify_for_window_state(None, None, false));
        assert!(!should_notify_for_window_state(
            Some(false),
            Some(true),
            false
        ));
        assert!(!should_notify_for_window_state(
            Some(true),
            Some(true),
            false
        ));
        assert!(!should_notify_for_window_state(
            Some(true),
            Some(false),
            false
        ));
    }

    #[test]
    fn success_notification_names_the_action_and_profile() {
        let (title, body) = operation_notification("start", "default", true);

        assert_eq!(title, "Colima start finished");
        assert!(body.contains("default"));
        assert!(body.contains("start"));
        assert!(!body.to_lowercase().contains("failed"));
    }

    #[test]
    fn failure_notification_points_at_the_app_without_command_output() {
        let (title, body) = operation_notification("update", "dev", false);

        assert_eq!(title, "Colima update failed");
        assert!(body.contains("dev"));
        assert!(body.contains("update"));
        assert!(body.contains("Open Colima Manager for details"));
        assert!(!body.to_lowercase().contains("stderr"));
    }
}
