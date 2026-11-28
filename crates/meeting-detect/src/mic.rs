use crate::MicUsage;

/// Return the strongest microphone-ownership signal available on this OS.
pub(crate) fn current_usage() -> MicUsage {
    platform::current_usage()
}

/// True when the platform can only report that a capture device is in use, not which process.
pub(crate) fn signal_is_approximate() -> bool {
    platform::signal_is_approximate()
}

#[cfg(any(target_os = "linux", test))]
fn process_from_properties(properties: &serde_json::Map<String, serde_json::Value>) -> crate::ProcessInfo {
    let string = |key: &str| properties.get(key).and_then(serde_json::Value::as_str);
    let executable = string("application.process.binary").map(str::to_string);
    let name = string("application.name")
        .or_else(|| string("media.name"))
        .or(executable.as_deref())
        .unwrap_or("microphone client")
        .to_string();
    let pid = properties.get("application.process.id").and_then(|value| {
        value
            .as_u64()
            .and_then(|pid| u32::try_from(pid).ok())
            .or_else(|| value.as_str().and_then(|pid| pid.parse().ok()))
    });
    crate::ProcessInfo {
        pid,
        name,
        executable,
        bundle_id: None,
    }
}

#[cfg(any(target_os = "linux", test))]
fn parse_pactl_json(input: &str) -> Option<MicUsage> {
    let streams = serde_json::from_str::<serde_json::Value>(input).ok()?.as_array()?.clone();
    let mut processes = Vec::new();
    let mut active = false;
    for stream in streams {
        let Some(stream) = stream.as_object() else { continue };
        let is_active = match stream.get("corked").and_then(serde_json::Value::as_bool) {
            Some(corked) => !corked,
            None => stream
                .get("state")
                .and_then(serde_json::Value::as_str)
                .map(|state| state.eq_ignore_ascii_case("running"))
                .unwrap_or(true),
        };
        if !is_active {
            continue;
        }
        active = true;
        if let Some(properties) = stream.get("properties").and_then(serde_json::Value::as_object) {
            let process = process_from_properties(properties);
            if !processes.contains(&process) {
                processes.push(process);
            }
        }
    }
    Some(MicUsage { active, processes })
}

#[cfg(any(target_os = "linux", test))]
fn unquote_pactl_value(value: &str) -> String {
    let value = value.trim();
    value
        .strip_prefix('"')
        .and_then(|value| value.strip_suffix('"'))
        .unwrap_or(value)
        .replace("\\\"", "\"")
        .replace("\\\\", "\\")
}

#[cfg(any(target_os = "linux", test))]
fn parse_pactl_text(input: &str) -> Option<MicUsage> {
    let mut saw_stream = false;
    let mut streams: Vec<(bool, serde_json::Map<String, serde_json::Value>)> = Vec::new();
    let mut current: Option<(bool, serde_json::Map<String, serde_json::Value>)> = None;

    for line in input.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Source Output #") {
            saw_stream = true;
            if let Some(stream) = current.take() {
                streams.push(stream);
            }
            current = Some((true, serde_json::Map::new()));
            continue;
        }
        let Some((active, properties)) = current.as_mut() else {
            continue;
        };
        if let Some(value) = trimmed.strip_prefix("Corked:") {
            *active = !value.trim().eq_ignore_ascii_case("yes");
            continue;
        }
        let Some((key, value)) = trimmed.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if matches!(
            key,
            "application.name" | "application.process.binary" | "application.process.id" | "media.name"
        ) {
            properties.insert(key.to_string(), serde_json::Value::String(unquote_pactl_value(value)));
        }
    }
    if let Some(stream) = current {
        streams.push(stream);
    }
    if !saw_stream {
        return None;
    }

    let mut processes = Vec::new();
    let mut active = false;
    for (stream_active, properties) in streams {
        if !stream_active {
            continue;
        }
        active = true;
        let process = process_from_properties(&properties);
        if !processes.contains(&process) {
            processes.push(process);
        }
    }
    Some(MicUsage { active, processes })
}

/// Parse `pw-dump` output: PipeWire's own JSON view, for hosts whose PulseAudio adapter is
/// missing but which still run PipeWire. A capture stream is a node of class
/// `Stream/Input/Audio`; `state == "running"` is what "the microphone is open" means here.
#[cfg(any(target_os = "linux", test))]
fn parse_pw_dump(input: &str) -> Option<MicUsage> {
    let objects = serde_json::from_str::<serde_json::Value>(input).ok()?.as_array()?.clone();
    let mut processes = Vec::new();
    let mut active = false;
    for object in objects {
        let Some(object) = object.as_object() else { continue };
        let Some(info) = object.get("info").and_then(serde_json::Value::as_object) else {
            continue;
        };
        let Some(properties) = info.get("props").and_then(serde_json::Value::as_object) else {
            continue;
        };
        let Some(class) = properties.get("media.class").and_then(serde_json::Value::as_str) else {
            continue;
        };
        if !class.eq_ignore_ascii_case("Stream/Input/Audio") {
            continue;
        }
        let running = info
            .get("state")
            .and_then(serde_json::Value::as_str)
            .is_none_or(|state| state.eq_ignore_ascii_case("running"));
        if !running {
            continue;
        }
        active = true;
        let process = process_from_properties(properties);
        if !processes.contains(&process) {
            processes.push(process);
        }
    }
    Some(MicUsage { active, processes })
}

#[cfg(any(target_os = "windows", test))]
fn decode_windows_executable_key(key: &str) -> String {
    key.replace('#', "\\")
}

#[cfg(target_os = "windows")]
mod platform {
    use crate::{MicUsage, ProcessInfo};
    use std::path::Path;
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    use windows::core::Interface;
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::Media::Audio::{
        eCapture, eConsole, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
        MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};

    const CONSENT_STORE: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";

    fn is_active(key: &RegKey) -> bool {
        matches!(key.get_value::<u64, _>("LastUsedTimeStop"), Ok(0))
    }

    fn nonpackaged_owner(owner_key: &str) -> ProcessInfo {
        let executable = super::decode_windows_executable_key(owner_key);
        let name = Path::new(&executable)
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .unwrap_or(owner_key)
            .to_string();
        ProcessInfo {
            pid: None,
            name,
            executable: Some(executable),
            bundle_id: None,
        }
    }

    fn collect_nonpackaged(key: &RegKey, owner: Option<&str>, processes: &mut Vec<ProcessInfo>) {
        if is_active(key) {
            if let Some(owner) = owner {
                let process = nonpackaged_owner(owner);
                if !processes.contains(&process) {
                    processes.push(process);
                }
            }
        }
        for child_name in key.enum_keys().flatten() {
            if let Ok(child) = key.open_subkey(&child_name) {
                collect_nonpackaged(&child, owner.or(Some(&child_name)), processes);
            }
        }
    }

    /// Resolve a pid to the process identity the service map understands.
    fn resolve_pids(pids: &[u32]) -> Vec<ProcessInfo> {
        if pids.is_empty() {
            return Vec::new();
        }
        let mut system = match System::new() {
            Ok(system) => system,
            // Without sysinfo there are no executable paths to map; the service
            // map then simply matches nothing, as it does for unknown pids.
            Err(err) => {
                tracing::warn!("sysinfo failed to initialize ({err}); meeting detection cannot map services this pass");
                return Vec::new();
            }
        };
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet),
        );
        let mut processes = Vec::new();
        for &pid in pids {
            let Some(process) = system.process(sysinfo::Pid::from_u32(pid)) else {
                continue;
            };
            let info = ProcessInfo {
                pid: Some(pid),
                name: process.name().to_string_lossy().into_owned(),
                executable: process.exe().map(|path| path.to_string_lossy().into_owned()),
                bundle_id: None,
            };
            if !processes.contains(&info) {
                processes.push(info);
            }
        }
        processes
    }

    /// Pids of the active capture sessions on the default input device.
    ///
    /// This is the audio stack naming the process that holds the microphone, rather than a
    /// Windows-only registry entry. An empty result falls back to the consent store below, so a
    /// backend where every session reports pid 0 still detects the same calls as before.
    fn capture_session_pids() -> Vec<u32> {
        // SAFETY: every COM result is checked. `CoInitializeEx` failing with RPC_E_CHANGED_MODE
        // means another library already initialized the apartment, which is fine; the objects
        // created here are released before returning.
        unsafe {
            let initialized = CoInitializeEx(None, COINIT_MULTITHREADED);
            if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
                return Vec::new();
            }
            let Ok(enumerator) =
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None::<&windows::core::IUnknown>, CLSCTX_ALL)
            else {
                return Vec::new();
            };
            let Ok(device) = enumerator.GetDefaultAudioEndpoint(eCapture, eConsole) else {
                return Vec::new();
            };
            let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                return Vec::new();
            };
            let Ok(sessions) = manager.GetSessionEnumerator() else {
                return Vec::new();
            };
            let count = sessions.GetCount().unwrap_or(0);
            let mut pids = Vec::new();
            for index in 0..count {
                let Ok(session) = sessions.GetSession(index) else {
                    continue;
                };
                // Sessions linger after a call; only an active one is using the device now.
                if session.GetState().ok() != Some(AudioSessionStateActive) {
                    continue;
                }
                let Ok(control) = session.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                let Ok(pid) = control.GetProcessId() else {
                    continue;
                };
                if pid != 0 && pid != std::process::id() && !pids.contains(&pid) {
                    pids.push(pid);
                }
            }
            pids
        }
    }

    /// Registry fallback: the consent store still names applications whose audio session reports
    /// no pid, and keeps the historical behaviour when the session API is unavailable.
    fn consent_store_processes() -> Vec<ProcessInfo> {
        let Ok(store) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(CONSENT_STORE) else {
            return Vec::new();
        };
        let mut processes = Vec::new();
        for child_name in store.enum_keys().flatten() {
            let Ok(child) = store.open_subkey(&child_name) else {
                continue;
            };
            if child_name.eq_ignore_ascii_case("NonPackaged") {
                collect_nonpackaged(&child, None, &mut processes);
            } else if is_active(&child) {
                processes.push(ProcessInfo {
                    pid: None,
                    name: child_name.clone(),
                    executable: None,
                    bundle_id: Some(child_name),
                });
            }
        }
        processes
    }

    pub(super) fn current_usage() -> MicUsage {
        let pids = capture_session_pids();
        let processes = resolve_pids(&pids);
        if !processes.is_empty() {
            return MicUsage { active: true, processes };
        }
        let processes = consent_store_processes();
        MicUsage {
            active: !processes.is_empty(),
            processes,
        }
    }

    pub(super) fn signal_is_approximate() -> bool {
        false
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use crate::MicUsage;
    use std::process::Command;

    fn output(command: &str, args: &[&str]) -> Option<String> {
        let output = Command::new(command).args(args).output().ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    }

    pub(super) fn current_usage() -> MicUsage {
        if let Some(usage) = output("pactl", &["-f", "json", "list", "source-outputs"])
            .as_deref()
            .and_then(super::parse_pactl_json)
        {
            return usage;
        }
        if let Some(usage) = output("pactl", &["list", "source-outputs"])
            .as_deref()
            .and_then(super::parse_pactl_text)
        {
            return usage;
        }
        // PipeWire hosts without the PulseAudio adapter still expose capture streams here.
        output("pw-dump", &[])
            .as_deref()
            .and_then(super::parse_pw_dump)
            .unwrap_or_default()
    }

    pub(super) fn signal_is_approximate() -> bool {
        false
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use crate::MicUsage;
    use coreaudio_sys::{
        kAudioDevicePropertyDeviceIsRunningSomewhere, kAudioHardwarePropertyDefaultInputDevice, kAudioObjectPropertyElementMain,
        kAudioObjectPropertyScopeGlobal, kAudioObjectSystemObject, AudioDeviceID, AudioObjectGetPropertyData,
        AudioObjectGetPropertyDataSize, AudioObjectPropertyAddress,
    };
    use std::{ffi::c_void, mem::size_of, ptr};
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

    /// Four-char CoreAudio selectors for process objects (macOS 14.2+). They are declared locally
    /// because `coreaudio-sys` generates its bindings from the build host's SDK, which may predate
    /// them; an OS that does not know them fails the size query and takes the fallback path.
    const PROCESS_OBJECT_LIST: u32 = u32::from_be_bytes(*b"prs#");
    const PROCESS_PID: u32 = u32::from_be_bytes(*b"ppid");
    const PROCESS_IS_RUNNING_INPUT: u32 = u32::from_be_bytes(*b"piri");

    fn address(selector: u32) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress {
            mSelector: selector,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain,
        }
    }

    unsafe fn property<T: Copy>(object: u32, selector: u32, value: &mut T) -> bool {
        let address = address(selector);
        let mut size = size_of::<T>() as u32;
        unsafe {
            AudioObjectGetPropertyData(object, &address, 0, ptr::null(), &mut size, value as *mut T as *mut c_void) == 0
                && size as usize == size_of::<T>()
        }
    }

    /// Read an array-of-u32 property, or `None` when the selector is unknown to this OS.
    unsafe fn array(object: u32, selector: u32) -> Option<Vec<u32>> {
        let address = address(selector);
        let mut size = 0_u32;
        if unsafe { AudioObjectGetPropertyDataSize(object, &address, 0, ptr::null(), &mut size) } != 0 {
            return None;
        }
        let mut values = vec![0_u32; (size as usize) / size_of::<u32>()];
        if values.is_empty() {
            return Some(values);
        }
        let mut written = size;
        if unsafe {
            AudioObjectGetPropertyData(
                object,
                &address,
                0,
                ptr::null(),
                &mut written,
                values.as_mut_ptr() as *mut c_void,
            )
        } != 0
        {
            return None;
        }
        values.truncate((written as usize) / size_of::<u32>());
        Some(values)
    }

    fn resolve_pids(pids: &[u32]) -> Vec<crate::ProcessInfo> {
        if pids.is_empty() {
            return Vec::new();
        }
        let mut system = match System::new() {
            Ok(system) => system,
            // Without sysinfo there are no executable paths to map; the service
            // map then simply matches nothing, as it does for unknown pids.
            Err(err) => {
                tracing::warn!("sysinfo failed to initialize ({err}); meeting detection cannot map services this pass");
                return Vec::new();
            }
        };
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet),
        );
        pids.iter()
            .filter_map(|&pid| {
                let process = system.process(sysinfo::Pid::from_u32(pid))?;
                Some(crate::ProcessInfo {
                    pid: Some(pid),
                    name: process.name().to_string_lossy().into_owned(),
                    executable: process.exe().map(|path| path.to_string_lossy().into_owned()),
                    bundle_id: None,
                })
            })
            .collect()
    }

    /// Pids of the process objects whose input is running, on an OS that offers process objects.
    /// `None` means this macOS predates the API or the query failed.
    fn process_object_pids() -> Option<Vec<u32>> {
        // SAFETY: CoreAudio property reads are checked; the property list is an array of
        // AudioObjectIDs, each owned by the system, and no pointer outlives the call.
        unsafe {
            let objects = array(kAudioObjectSystemObject, PROCESS_OBJECT_LIST)?;
            let mut pids = Vec::new();
            for object in objects {
                let mut running: u32 = 0;
                if !property(object, PROCESS_IS_RUNNING_INPUT, &mut running) || running == 0 {
                    continue;
                }
                let mut pid: u32 = 0;
                if property(object, PROCESS_PID, &mut pid) && pid != 0 && !pids.contains(&pid) {
                    pids.push(pid);
                }
            }
            Some(pids)
        }
    }

    fn microphone_is_live() -> bool {
        let mut device: AudioDeviceID = 0;
        if !unsafe {
            property(
                kAudioObjectSystemObject,
                kAudioHardwarePropertyDefaultInputDevice,
                &mut device,
            )
        } || device == 0
        {
            return false;
        }
        let mut running: u32 = 0;
        // One expression: written as a bare block statement, `&&running` would parse as two
        // reference operators and compare a `&&u32` with an integer.
        let queried = unsafe { property(device, kAudioDevicePropertyDeviceIsRunningSomewhere, &mut running) };
        queried && running != 0
    }

    pub(super) fn current_usage() -> MicUsage {
        // The cheap device flag first: no capture device is open, so nothing else needs asking.
        if !microphone_is_live() {
            return MicUsage::default();
        }
        if let Some(pids) = process_object_pids() {
            let processes = resolve_pids(&pids);
            // The API exists, so an empty list is a real answer: nothing is capturing input.
            return MicUsage {
                active: !processes.is_empty(),
                processes,
            };
        }
        MicUsage {
            active: true,
            processes: Vec::new(),
        }
    }

    /// Whether this OS can name the input-owning processes; false means the signal is approximate.
    pub(super) fn signal_is_approximate() -> bool {
        !process_object_pids_available()
    }

    fn process_object_pids_available() -> bool {
        // SAFETY: a size query on the system object, with no buffers involved.
        unsafe {
            let address = address(PROCESS_OBJECT_LIST);
            let mut size = 0_u32;
            AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &address, 0, ptr::null(), &mut size) == 0
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
mod platform {
    use crate::MicUsage;

    pub(super) fn current_usage() -> MicUsage {
        MicUsage::default()
    }

    pub(super) fn signal_is_approximate() -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_active_and_corked_pactl_json_streams() {
        let input = r#"[
          {"corked": false, "properties": {
            "application.name": "Firefox", "application.process.binary": "firefox", "application.process.id": "42"
          }},
          {"corked": true, "properties": {"application.name": "Ignored"}}
        ]"#;
        let usage = parse_pactl_json(input).unwrap();
        assert!(usage.active);
        assert_eq!(usage.processes.len(), 1);
        assert_eq!(usage.processes[0].pid, Some(42));
        assert_eq!(usage.processes[0].executable.as_deref(), Some("firefox"));
    }

    #[test]
    fn rejects_malformed_json_and_parses_text_fallback() {
        assert!(parse_pactl_json("not json").is_none());
        let text = r#"
Source Output #17
    Corked: no
    Properties:
        application.name = "Microsoft Teams"
        application.process.binary = "ms-teams"
        application.process.id = "501"
Source Output #18
    Corked: yes
    Properties:
        application.name = "Muted"
"#;
        let usage = parse_pactl_text(text).unwrap();
        assert!(usage.active);
        assert_eq!(usage.processes.len(), 1);
        assert_eq!(usage.processes[0].name, "Microsoft Teams");
        assert_eq!(usage.processes[0].pid, Some(501));
        assert!(parse_pactl_text("garbage").is_none());
    }

    #[test]
    fn parses_pipewire_capture_streams_and_ignores_suspended_ones() {
        let input = r#"[
          {"id": 40, "type": "PipeWire:Interface:Node", "info": {
            "state": "running",
            "props": {
              "media.class": "Stream/Input/Audio",
              "application.name": "Telegram Desktop",
              "application.process.binary": "telegram-desktop",
              "application.process.id": 77
            }
          }},
          {"id": 41, "type": "PipeWire:Interface:Node", "info": {
            "state": "suspended",
            "props": {"media.class": "Stream/Input/Audio", "application.name": "Suspended"}
          }},
          {"id": 42, "type": "PipeWire:Interface:Node", "info": {
            "state": "running",
            "props": {"media.class": "Stream/Output/Audio", "application.name": "Speaker"}
          }}
        ]"#;
        let usage = parse_pw_dump(input).unwrap();
        assert!(usage.active);
        assert_eq!(usage.processes.len(), 1);
        assert_eq!(usage.processes[0].name, "Telegram Desktop");
        assert_eq!(usage.processes[0].pid, Some(77));
        assert!(parse_pw_dump("not json").is_none());
    }

    #[test]
    fn decodes_windows_nonpackaged_executable_keys() {
        assert_eq!(
            decode_windows_executable_key(r"C:#Program Files#Zoom#bin#Zoom.exe"),
            r"C:\Program Files\Zoom\bin\Zoom.exe"
        );
    }
}
