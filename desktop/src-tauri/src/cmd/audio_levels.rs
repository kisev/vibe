//! Per-stream level metering for the recording UI.
//!
//! One meter belongs to one capture stream, so several devices each report their own peak. The
//! payload keeps the older microphone/system tag (the compact browser chrome draws two bars) and
//! adds the device name the recording screen uses for one meter per selected device.

use serde::Serialize;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::Instant;
use tauri::{AppHandle, Emitter};

/// Which captured source a level belongs to. Input devices are the microphone, output devices
/// (loopback) are the system audio; the UI keeps one meter per tag.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RecordLevelDevice {
    Microphone,
    System,
}

/// Payload of the app-wide `record_level` event: that stream's own peak, ~10 times per second.
/// `deviceName` lets the recording screen draw one meter per device; `device` keeps the older
/// two-source chrome working without it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordLevelPayload {
    pub device: RecordLevelDevice,
    pub device_name: String,
    pub level: f32,
}

pub(super) fn level_device_for(is_input: bool) -> RecordLevelDevice {
    if is_input {
        RecordLevelDevice::Microphone
    } else {
        RecordLevelDevice::System
    }
}

/// At most ~10 `record_level` events per second per source reach the webview.
const LEVEL_EMIT_INTERVAL_MS: u64 = 100;

/// One per capture stream, so each source keeps its own peak and throttle clock (no max across
/// devices). Events are emitted app-wide, not to `main`, so the browser chrome can read them too.
///
/// Everything here is atomic and allocation-free at sample rate: the audio callback only does a
/// few relaxed loads/stores, and once per 100ms also performs the (non-blocking) `emit`.
pub(super) struct LevelMeter {
    app_handle: AppHandle,
    device: RecordLevelDevice,
    device_name: String,
    started_at: Instant,
    /// Max level seen since the last emit, stored as `f32::to_bits` (monotonic for +0.0..=1.0).
    peak_bits: AtomicU32,
    last_emit_ms: AtomicU64,
}

impl LevelMeter {
    pub(super) fn new(app_handle: AppHandle, device: RecordLevelDevice, device_name: String) -> Self {
        Self {
            app_handle,
            device,
            device_name,
            started_at: Instant::now(),
            peak_bits: AtomicU32::new(0),
            last_emit_ms: AtomicU64::new(0),
        }
    }

    /// Accumulate one buffer's peak and emit if the throttle window elapsed.
    pub(super) fn push(&self, peak: f32) {
        self.peak_bits.fetch_max(peak.to_bits(), Ordering::Relaxed);

        let now_ms = self.started_at.elapsed().as_millis() as u64;
        let last_ms = self.last_emit_ms.load(Ordering::Relaxed);
        if now_ms.saturating_sub(last_ms) < LEVEL_EMIT_INTERVAL_MS {
            return;
        }
        // A meter belongs to one stream, but keep the CAS so a re-entrant callback can never
        // double-emit a window.
        if self
            .last_emit_ms
            .compare_exchange(last_ms, now_ms, Ordering::Relaxed, Ordering::Relaxed)
            .is_err()
        {
            return;
        }
        let level = f32::from_bits(self.peak_bits.swap(0, Ordering::Relaxed)).clamp(0.0, 1.0);
        self.app_handle
            .emit(
                "record_level",
                RecordLevelPayload {
                    device: self.device,
                    device_name: self.device_name.clone(),
                    level,
                },
            )
            .ok();
    }
}

#[cfg(test)]
mod tests {
    use super::{level_device_for, RecordLevelDevice, RecordLevelPayload};
    use serde_json::json;

    #[test]
    fn input_devices_tag_as_microphone_and_outputs_as_system() {
        assert_eq!(level_device_for(true), RecordLevelDevice::Microphone);
        assert_eq!(level_device_for(false), RecordLevelDevice::System);
    }

    #[test]
    fn level_payload_serializes_with_its_device_tag_and_name() {
        let mic = RecordLevelPayload {
            device: RecordLevelDevice::Microphone,
            device_name: "USB Mic".to_string(),
            level: 0.25,
        };
        assert_eq!(
            serde_json::to_value(mic).expect("serialize"),
            json!({"device": "microphone", "deviceName": "USB Mic", "level": 0.25})
        );

        let system = RecordLevelPayload {
            device: RecordLevelDevice::System,
            device_name: "Speakers".to_string(),
            level: 0.0,
        };
        assert_eq!(
            serde_json::to_value(system).expect("serialize"),
            json!({"device": "system", "deviceName": "Speakers", "level": 0.0})
        );
    }
}
