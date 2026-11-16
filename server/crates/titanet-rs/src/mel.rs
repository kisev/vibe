//! Kaldi-compatible log-mel fbank in the configuration sherpa-onnx uses for NeMo
//! models: snip_edges, no DC removal, in-frame pre-emphasis, a periodic Hann
//! window, a Slaney-normalized librosa mel bank over `[low, high]`, a hard log
//! floor at `f32::EPSILON`, then per-feature normalization over the utterance.
//!
//! Frame geometry follows kaldi-native-fbank: a frame starts at `t * hop` and
//! must fit inside the signal, so `frames = 1 + (samples - win) / hop`.

use std::f64::consts::PI;
use std::sync::Arc;
use std::time::Instant;

use rayon::prelude::*;
use rustfft::num_complex::Complex64;
use rustfft::{Fft, FftPlanner};

#[derive(Debug, Clone)]
pub struct MelConfig {
    pub sample_rate: usize,
    pub num_mels: usize,
    pub n_fft: usize,
    pub win_length: usize,
    pub hop_length: usize,
    pub preemphasis: f32,
    pub mel_low_freq: f32,
    pub mel_high_freq: f32,
    pub log_eps: f64,
}

/// Time-major `[num_frames, num_mels]` normalized features.
pub struct MelFeatures {
    pub data: Vec<f32>,
    pub num_frames: usize,
}

pub struct MelFrontend {
    config: MelConfig,
    window: Vec<f64>,
    filterbank: Vec<f32>,
    fft: Arc<dyn Fft<f64>>,
}

impl MelFrontend {
    pub fn new(config: MelConfig) -> Self {
        let window = periodic_hann_padded(config.win_length, config.n_fft);
        let filterbank = slaney_filterbank(&config);
        let fft = FftPlanner::<f64>::new().plan_fft_forward(config.n_fft);
        Self {
            config,
            window,
            filterbank,
            fft,
        }
    }

    pub fn num_frames(&self, samples: usize) -> usize {
        if samples < self.config.win_length {
            0
        } else {
            1 + (samples - self.config.win_length) / self.config.hop_length
        }
    }

    pub fn compute(&self, pcm: &[f32]) -> MelFeatures {
        let started = Instant::now();
        let cfg = &self.config;
        let num_frames = self.num_frames(pcm.len());
        let num_mels = cfg.num_mels;
        let num_freq = cfg.n_fft / 2 + 1;
        let mut data = vec![0.0f32; num_frames * num_mels];

        data.par_chunks_mut(num_mels).enumerate().for_each_init(
            || {
                (
                    vec![Complex64::default(); cfg.n_fft],
                    vec![0.0f64; num_freq],
                    vec![0.0f64; cfg.win_length],
                )
            },
            |(frame, power, chunk), (t, out)| {
                let start = t * cfg.hop_length;
                for (dst, &src) in chunk.iter_mut().zip(&pcm[start..start + cfg.win_length]) {
                    *dst = src as f64;
                }
                // Descending, so each step sees the untouched previous sample,
                // exactly like kaldi-native-fbank's in-frame pre-emphasis.
                for i in (1..cfg.win_length).rev() {
                    chunk[i] -= cfg.preemphasis as f64 * chunk[i - 1];
                }
                chunk[0] -= cfg.preemphasis as f64 * chunk[0];

                for k in 0..cfg.n_fft {
                    frame[k] = Complex64::new(chunk.get(k).copied().unwrap_or(0.0) * self.window[k], 0.0);
                }
                self.fft.process(frame);
                for k in 0..num_freq {
                    power[k] = frame[k].norm_sqr();
                }
                for (m, value) in out.iter_mut().enumerate() {
                    let row = &self.filterbank[m * num_freq..(m + 1) * num_freq];
                    let energy = row.iter().zip(power.iter()).map(|(&w, &p)| w as f64 * p).sum::<f64>();
                    *value = energy.max(cfg.log_eps).ln() as f32;
                }
            },
        );

        normalize_per_feature(&mut data, num_frames, num_mels);
        tracing::debug!(
            samples = pcm.len(),
            num_frames,
            ms = started.elapsed().as_secs_f64() * 1e3,
            "mel features"
        );
        MelFeatures { data, num_frames }
    }
}

/// NeMo's `per_feature` normalization as sherpa-onnx implements it: subtract
/// each feature's mean over time and divide by its standard deviation, with a
/// `1e-5` floor on the divisor.
fn normalize_per_feature(data: &mut [f32], num_frames: usize, num_mels: usize) {
    if num_frames == 0 {
        return;
    }
    for m in 0..num_mels {
        let mut mean = 0.0f64;
        for t in 0..num_frames {
            mean += data[t * num_mels + m] as f64;
        }
        mean /= num_frames as f64;
        let mut variance = 0.0f64;
        for t in 0..num_frames {
            let delta = data[t * num_mels + m] as f64 - mean;
            variance += delta * delta;
        }
        variance /= num_frames as f64;
        let std = variance.sqrt();
        let divisor = (std + 1e-5) as f32;
        for t in 0..num_frames {
            let value = &mut data[t * num_mels + m];
            *value = (*value - mean as f32) / divisor;
        }
    }
}

/// `torch.hann_window(win_length, periodic=True)` centered in an `n_fft` frame.
fn periodic_hann_padded(win_length: usize, n_fft: usize) -> Vec<f64> {
    let mut window = vec![0.0; n_fft];
    let offset = (n_fft - win_length) / 2;
    for k in 0..win_length {
        window[offset + k] = 0.5 - 0.5 * (2.0 * PI * k as f64 / win_length as f64).cos();
    }
    window
}

fn hz_to_mel(hz: f64) -> f64 {
    const FSP: f64 = 200.0 / 3.0;
    if hz < 1000.0 {
        hz / FSP
    } else {
        1000.0 / FSP + (hz / 1000.0).ln() / (6.4f64.ln() / 27.0)
    }
}

fn mel_to_hz(mel: f64) -> f64 {
    const FSP: f64 = 200.0 / 3.0;
    let min_log_mel = 1000.0 / FSP;
    if mel < min_log_mel {
        mel * FSP
    } else {
        1000.0 * ((6.4f64.ln() / 27.0) * (mel - min_log_mel)).exp()
    }
}

/// `librosa.filters.mel(norm="slaney")` over `[low, high]`, row-major
/// `[num_mels, n_fft / 2 + 1]`.
fn slaney_filterbank(cfg: &MelConfig) -> Vec<f32> {
    let num_freq = cfg.n_fft / 2 + 1;
    let mel_low = hz_to_mel(cfg.mel_low_freq as f64);
    let mel_high = hz_to_mel(cfg.mel_high_freq as f64);
    let delta = (mel_high - mel_low) / (cfg.num_mels + 1) as f64;
    let mut result = vec![0.0; cfg.num_mels * num_freq];
    for m in 0..cfg.num_mels {
        let left = mel_to_hz(mel_low + m as f64 * delta);
        let center = mel_to_hz(mel_low + (m + 1) as f64 * delta);
        let right = mel_to_hz(mel_low + (m + 2) as f64 * delta);
        let scale = 2.0 / (right - left);
        for k in 0..num_freq {
            let hz = cfg.sample_rate as f64 * k as f64 / cfg.n_fft as f64;
            let lower = (hz - left) / (center - left);
            let upper = (right - hz) / (right - center);
            result[m * num_freq + k] = (lower.min(upper).max(0.0) * scale) as f32;
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frontend() -> MelFrontend {
        MelFrontend::new(MelConfig {
            sample_rate: 16_000,
            num_mels: 80,
            n_fft: 512,
            win_length: 400,
            hop_length: 160,
            preemphasis: 0.97,
            mel_low_freq: 0.0,
            mel_high_freq: 7600.0,
            log_eps: f32::EPSILON as f64,
        })
    }

    #[test]
    fn geometry_matches_snip_edges() {
        let features = frontend().compute(&vec![0.0; 16_000]);
        assert_eq!(features.num_frames, 98);
        assert_eq!(features.data.len(), 98 * 80);
        // Silence is the log floor in every bin; normalization then makes each
        // feature zero (its own mean), so the whole matrix is finite.
        assert!(features.data.iter().all(|value| value.is_finite()));
    }

    #[test]
    fn audio_shorter_than_a_frame_yields_no_frames() {
        let frontend = frontend();
        assert_eq!(frontend.num_frames(399), 0);
        assert_eq!(frontend.compute(&vec![0.0; 399]).num_frames, 0);
    }
}
