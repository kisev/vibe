//! The log-mel frontends the models compute on. Three extractors are
//! reproduced, each with the arithmetic it was verified against its own
//! reference with: NeMo's filterbank features (the ASR families), the
//! Nemotron streaming extractor in its offline form (the diarizer), and the
//! kaldi-style fbank sherpa-onnx configures for NeMo speaker models (the
//! speaker embedder).

use rayon::prelude::*;
use rustfft::num_complex::Complex64;
use rustfft::{Fft, FftPlanner};
use std::f64::consts::PI;
use std::sync::Arc;

use crate::{Error, Result};

const LOG_EPS: f64 = 5.960_464_477_539_063e-8;

/// Which extractor a frontend reproduces. The styles differ in frame
/// geometry, padding, window, log and normalization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Style {
    /// NeMo's `FilterbankFeatures`: a reflect-padded centered STFT with
    /// pre-emphasis over the whole signal, a symmetric Hann window and
    /// `ln(x + 2^-24)`. `extra_frame` and `per_feature_normalize` select
    /// between the TDT v3 and the RNN-T exports.
    #[default]
    Nemo,
    /// `NemotronAsrStreamingFeatureExtractor`, offline form: a zero-padded
    /// centered STFT, one frame past the valid ones — which stays zero — and
    /// no normalization.
    NemotronOffline,
    /// kaldi-native-fbank as sherpa-onnx configures it for NeMo speaker
    /// models: snip_edges frame geometry, in-frame pre-emphasis, a periodic
    /// Hann window, a hard log floor (`log_floor`) and the sherpa
    /// per-feature normalization.
    Kaldi,
}

#[derive(Debug, Clone)]
pub struct MelConfig {
    pub sample_rate: usize,
    pub num_mels: usize,
    pub n_fft: usize,
    pub win_length: usize,
    pub hop_length: usize,
    pub pre_emphasis: f32,
    pub f_min: f32,
    pub f_max: f32,
    /// NeMo reports floor(n / hop) valid frames even though the centered
    /// window makes one more; the RNN-T exports count it and TDT v3 does not.
    pub extra_frame: bool,
    /// `FilterbankFeatures(normalize="per_feature")`: per-mel sample variance
    /// over time, which the RNN-T exports apply and TDT v3 does not.
    pub per_feature_normalize: bool,
    pub style: Style,
    /// The hard floor of the log in the Kaldi style.
    pub log_floor: f64,
    /// The family name, for the errors the frontend can raise.
    pub family: &'static str,
}

impl Default for MelConfig {
    fn default() -> Self {
        Self {
            sample_rate: 16_000,
            num_mels: 128,
            n_fft: 512,
            win_length: 400,
            hop_length: 160,
            pre_emphasis: 0.97,
            f_min: 0.0,
            f_max: 8_000.0,
            extra_frame: false,
            per_feature_normalize: true,
            style: Style::Nemo,
            log_floor: f32::EPSILON as f64,
            family: "parakeet",
        }
    }
}

#[derive(Debug, Clone)]
pub struct MelFeatures {
    /// Row-major `[num_mels, num_frames]` natural-log mel power.
    pub data: Vec<f32>,
    pub num_mels: usize,
    pub num_frames: usize,
    /// Frames before this index carry audio; the rest are zeroed padding
    /// (`NemotronOffline`), so every other style sets it to `num_frames`.
    pub num_valid: usize,
}

impl MelFeatures {
    /// The same features time-major, `[num_frames, num_mels]`: the layout the
    /// support models' graphs read.
    pub fn time_major(&self) -> Vec<f32> {
        let mut output = vec![0.0f32; self.data.len()];
        for m in 0..self.num_mels {
            for t in 0..self.num_frames {
                output[t * self.num_mels + m] = self.data[m * self.num_frames + t];
            }
        }
        output
    }
}

pub struct MelFrontend {
    config: MelConfig,
    window: Vec<f64>,
    filterbank: Vec<f32>,
    fft: Arc<dyn Fft<f64>>,
}

impl MelFrontend {
    pub fn new(config: MelConfig) -> Result<Self> {
        if config.n_fft == 0
            || !config.n_fft.is_power_of_two()
            || config.win_length > config.n_fft
            || config.hop_length == 0
            || config.num_mels == 0
            || config.log_floor <= 0.0
        {
            return Err(Error::InvalidMetadata {
                key: "stt.frontend",
                message: "invalid FFT/mel dimensions".into(),
            });
        }
        let window = match config.style {
            Style::Kaldi => periodic_hann_padded(config.win_length, config.n_fft),
            _ => hann_symmetric_padded(config.win_length, config.n_fft),
        };
        let filterbank = slaney_filterbank(&config);
        let fft = FftPlanner::<f64>::new().plan_fft_forward(config.n_fft);
        Ok(Self {
            config,
            window,
            filterbank,
            fft,
        })
    }

    pub fn config(&self) -> &MelConfig {
        &self.config
    }

    /// The frames `compute` yields for `samples` samples, by the style's
    /// frame geometry.
    pub fn num_frames(&self, samples: usize) -> usize {
        match self.config.style {
            Style::Kaldi => {
                if samples < self.config.win_length {
                    0
                } else {
                    1 + (samples - self.config.win_length) / self.config.hop_length
                }
            }
            _ => samples / self.config.hop_length + usize::from(self.extra_frame()),
        }
    }

    pub fn compute(&self, pcm: &[f32]) -> Result<MelFeatures> {
        match self.config.style {
            Style::Nemo => self.compute_nemo(pcm),
            Style::NemotronOffline => self.compute_streaming_offline(pcm),
            Style::Kaldi => self.compute_kaldi(pcm),
        }
    }

    /// The centered styles count the extra frame; TDT v3 alone does not.
    fn extra_frame(&self) -> bool {
        self.config.style == Style::NemotronOffline || self.config.extra_frame
    }

    /// One centered frame: window, FFT, power spectrum, mel bank, `ln(x + eps)`.
    fn centered_frame(&self, frame: &mut [Complex64], power: &mut [f64], padded: &[f64], start: usize) -> Vec<f32> {
        let cfg = &self.config;
        let num_freq = cfg.n_fft / 2 + 1;
        for k in 0..cfg.n_fft {
            frame[k] = Complex64::new(padded[start + k] * self.window[k], 0.0);
        }
        self.fft.process(frame);
        for k in 0..num_freq {
            power[k] = frame[k].norm_sqr();
        }
        (0..cfg.num_mels)
            .map(|m| {
                let row = &self.filterbank[m * num_freq..(m + 1) * num_freq];
                let sum = row.iter().zip(power.iter()).map(|(&w, &p)| w as f64 * p).sum::<f64>();
                (sum + LOG_EPS).ln() as f32
            })
            .collect()
    }

    /// The offline form of the streaming extractor: only the valid frames are
    /// computed and the one past them stays zero, as the HF extractor leaves it.
    fn compute_streaming_offline(&self, pcm: &[f32]) -> Result<MelFeatures> {
        let cfg = &self.config;
        if pcm.is_empty() {
            return Err(Error::Load(format!("{} received no audio", cfg.family)));
        }
        let pad = cfg.n_fft / 2;
        let num_valid = pcm.len() / cfg.hop_length;
        let num_frames = num_valid + 1;
        let mut padded = vec![0.0f64; pcm.len() + 2 * pad];
        padded[pad] = pcm[0] as f64;
        for i in 1..pcm.len() {
            padded[pad + i] = pcm[i] as f64 - cfg.pre_emphasis as f64 * pcm[i - 1] as f64;
        }

        let num_freq = cfg.n_fft / 2 + 1;
        let frames: Vec<Vec<f32>> = (0..num_valid)
            .into_par_iter()
            .map_init(
                || (vec![Complex64::default(); cfg.n_fft], vec![0.0f64; num_freq]),
                |(frame, power), t| self.centered_frame(frame, power, &padded, t * cfg.hop_length),
            )
            .collect();
        let mut output = vec![0.0f32; cfg.num_mels * num_frames];
        for (t, frame) in frames.iter().enumerate() {
            for m in 0..cfg.num_mels {
                output[m * num_frames + t] = frame[m];
            }
        }
        Ok(MelFeatures {
            data: output,
            num_mels: cfg.num_mels,
            num_frames,
            num_valid,
        })
    }

    /// kaldi-native-fbank's `snip_edges` geometry: a frame starts at
    /// `t * hop` and fits inside the signal; the pre-emphasis runs inside
    /// the frame, and the log has a hard floor.
    fn compute_kaldi(&self, pcm: &[f32]) -> Result<MelFeatures> {
        let cfg = &self.config;
        let num_frames = self.num_frames(pcm.len());
        let num_freq = cfg.n_fft / 2 + 1;
        let frames: Vec<Vec<f32>> = (0..num_frames)
            .into_par_iter()
            .map_init(
                || {
                    (
                        vec![Complex64::default(); cfg.n_fft],
                        vec![0.0f64; num_freq],
                        vec![0.0f64; cfg.win_length],
                    )
                },
                |(frame, power, chunk), t| {
                    let start = t * cfg.hop_length;
                    for (dst, &src) in chunk.iter_mut().zip(&pcm[start..start + cfg.win_length]) {
                        *dst = src as f64;
                    }
                    // Descending, so each step sees the untouched previous sample.
                    for i in (1..cfg.win_length).rev() {
                        chunk[i] -= cfg.pre_emphasis as f64 * chunk[i - 1];
                    }
                    chunk[0] -= cfg.pre_emphasis as f64 * chunk[0];

                    for k in 0..cfg.n_fft {
                        frame[k] = Complex64::new(chunk.get(k).copied().unwrap_or(0.0) * self.window[k], 0.0);
                    }
                    self.fft.process(frame);
                    for k in 0..num_freq {
                        power[k] = frame[k].norm_sqr();
                    }
                    (0..cfg.num_mels)
                        .map(|m| {
                            let row = &self.filterbank[m * num_freq..(m + 1) * num_freq];
                            let energy = row.iter().zip(power.iter()).map(|(&w, &p)| w as f64 * p).sum::<f64>();
                            energy.max(cfg.log_floor).ln() as f32
                        })
                        .collect()
                },
            )
            .collect();
        let mut output = vec![0.0f32; cfg.num_mels * num_frames];
        for (t, frame) in frames.iter().enumerate() {
            for m in 0..cfg.num_mels {
                output[m * num_frames + t] = frame[m];
            }
        }
        normalize_sherpa(&mut output, num_frames, cfg.num_mels);
        Ok(MelFeatures {
            data: output,
            num_mels: cfg.num_mels,
            num_frames,
            num_valid: num_frames,
        })
    }

    /// NeMo's `FilterbankFeatures`: reflect-padded centered STFT,
    /// whole-signal pre-emphasis, and the optional per-feature normalization.
    fn compute_nemo(&self, pcm: &[f32]) -> Result<MelFeatures> {
        let cfg = &self.config;
        let pad = cfg.n_fft / 2;
        if pcm.len() < pad + 1 {
            return Err(Error::Load(format!(
                "audio is too short for {}'s reflect-padded frontend",
                cfg.family
            )));
        }
        // NeMo reports floor(n_samples / hop) valid frames even though
        // centered padding makes one additional FFT window available; the
        // RNN-T exports count that window.
        let num_frames = pcm.len() / cfg.hop_length + usize::from(cfg.extra_frame);
        let mut emphasized = vec![0.0f64; pcm.len()];
        emphasized[0] = pcm[0] as f64;
        for i in 1..pcm.len() {
            emphasized[i] = pcm[i] as f64 - cfg.pre_emphasis as f64 * pcm[i - 1] as f64;
        }
        let mut padded = vec![0.0f64; pcm.len() + 2 * pad];
        for i in 0..pad {
            padded[i] = emphasized[pad - i];
        }
        padded[pad..pad + pcm.len()].copy_from_slice(&emphasized);
        for i in 0..pad {
            padded[pad + pcm.len() + i] = emphasized[pcm.len() - 2 - i];
        }

        let num_freq = cfg.n_fft / 2 + 1;
        let frames: Vec<Vec<f32>> = (0..num_frames)
            .into_par_iter()
            .map_init(
                || (vec![Complex64::default(); cfg.n_fft], vec![0.0f32; num_freq]),
                |(frame, power), t| {
                    let start = t * cfg.hop_length;
                    for k in 0..cfg.n_fft {
                        frame[k] = Complex64::new(padded[start + k] * self.window[k], 0.0);
                    }
                    self.fft.process(frame);
                    for k in 0..num_freq {
                        power[k] = frame[k].norm_sqr() as f32;
                    }
                    (0..cfg.num_mels)
                        .map(|m| {
                            let row = &self.filterbank[m * num_freq..(m + 1) * num_freq];
                            let sum = row.iter().zip(power.iter()).map(|(&a, &b)| a as f64 * b as f64).sum::<f64>();
                            (sum + LOG_EPS).ln() as f32
                        })
                        .collect::<Vec<_>>()
                },
            )
            .collect::<Vec<_>>();
        let mut output = vec![0.0f32; cfg.num_mels * num_frames];
        for (t, frame) in frames.iter().enumerate() {
            for m in 0..cfg.num_mels {
                output[m * num_frames + t] = frame[m];
            }
        }
        if cfg.per_feature_normalize {
            // NeMo FilterbankFeatures(normalize="per_feature"): sample
            // variance over time (Bessel correction), then epsilon is added
            // to std outside sqrt.
            let denominator = num_frames.saturating_sub(1).max(1) as f64;
            for m in 0..cfg.num_mels {
                let row = &mut output[m * num_frames..(m + 1) * num_frames];
                let mean = row.iter().map(|&value| value as f64).sum::<f64>() / num_frames.max(1) as f64;
                let variance = row
                    .iter()
                    .map(|&value| {
                        let delta = value as f64 - mean;
                        delta * delta
                    })
                    .sum::<f64>()
                    / denominator;
                let scale = 1.0 / (variance.sqrt() as f32 + 1.0e-5);
                for value in row {
                    *value = (*value - mean as f32) * scale;
                }
            }
        }
        Ok(MelFeatures {
            data: output,
            num_mels: cfg.num_mels,
            num_frames,
            num_valid: num_frames,
        })
    }
}

/// NeMo's `per_feature` normalization as sherpa-onnx implements it: subtract
/// each feature's mean over time and divide by its standard deviation, with a
/// `1e-5` floor on the divisor.
fn normalize_sherpa(data: &mut [f32], num_frames: usize, num_mels: usize) {
    if num_frames == 0 {
        return;
    }
    for m in 0..num_mels {
        let row = &mut data[m * num_frames..(m + 1) * num_frames];
        let mut mean = 0.0f64;
        for value in row.iter() {
            mean += *value as f64;
        }
        mean /= num_frames as f64;
        let mut variance = 0.0f64;
        for value in row.iter() {
            let delta = *value as f64 - mean;
            variance += delta * delta;
        }
        variance /= num_frames as f64;
        let divisor = (variance.sqrt() + 1e-5) as f32;
        for value in row.iter_mut() {
            *value = (*value - mean as f32) / divisor;
        }
    }
}

/// `torch.hann_window(win_length, periodic=False)` centered in an `n_fft` frame, as `torch.stft` pads it.
fn hann_symmetric_padded(win_length: usize, n_fft: usize) -> Vec<f64> {
    let mut result = vec![0.0; n_fft];
    let offset = (n_fft - win_length) / 2;
    for k in 0..win_length {
        result[offset + k] = 0.5 - 0.5 * (2.0 * PI * k as f64 / (win_length - 1) as f64).cos();
    }
    result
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

fn slaney_filterbank(cfg: &MelConfig) -> Vec<f32> {
    let num_freq = cfg.n_fft / 2 + 1;
    let mel_min = hz_to_mel(cfg.f_min as f64);
    let mel_max = hz_to_mel(cfg.f_max as f64);
    // librosa spreads the bounds over the interval; kaldi-native-fbank steps
    // by a precomputed delta. The two round differently, so each style keeps its own.
    let bounds: Vec<f64> = match cfg.style {
        Style::Kaldi => {
            let delta = (mel_max - mel_min) / (cfg.num_mels + 1) as f64;
            (0..cfg.num_mels + 2).map(|m| mel_to_hz(mel_min + m as f64 * delta)).collect()
        }
        _ => (0..cfg.num_mels + 2)
            .map(|m| mel_to_hz(mel_min + (mel_max - mel_min) * m as f64 / (cfg.num_mels + 1) as f64))
            .collect(),
    };
    let mut result = vec![0.0; cfg.num_mels * num_freq];
    for m in 0..cfg.num_mels {
        let left = bounds[m];
        let center = bounds[m + 1];
        let right = bounds[m + 2];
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

    /// A deterministic signal, so the reference values below stay comparable.
    fn signal() -> Vec<f32> {
        (0..16_000usize)
            .map(|i| ((i as f64) * 0.001).sin() as f32 * 0.5 + ((i as f64 * 0.017).cos() as f32) * 0.25)
            .collect()
    }

    /// The first four mel bins of frame `t`, as raw bits.
    fn pick(features: &MelFeatures, t: usize) -> Vec<u32> {
        (0..4).map(|m| features.data[m * features.num_frames + t].to_bits()).collect()
    }

    fn tita() -> MelFrontend {
        MelFrontend::new(MelConfig {
            num_mels: 80,
            f_max: 7600.0,
            style: Style::Kaldi,
            family: "titanet",
            ..MelConfig::default()
        })
        .unwrap()
    }

    fn diar() -> MelFrontend {
        MelFrontend::new(MelConfig {
            style: Style::NemotronOffline,
            family: "nemotron_diarize",
            ..MelConfig::default()
        })
        .unwrap()
    }

    #[test]
    fn parakeet_geometry() {
        let frontend = MelFrontend::new(MelConfig::default()).unwrap();
        let features = frontend.compute(&vec![0.0; 16_000]).unwrap();
        assert_eq!((features.num_mels, features.num_frames, features.num_valid), (128, 100, 100));
        assert!(features.data.iter().all(|x| x.is_finite()));
    }

    /// The values the diarizer's own frontend produced on the reference
    /// signal before it moved here; the last frame is the zeroed one past the audio.
    #[test]
    fn streaming_offline_matches_the_diarizer_reference() {
        let frontend = diar();
        let features = frontend.compute(&signal()).unwrap();
        assert_eq!((features.num_frames, features.num_valid), (101, 100));
        assert_eq!(pick(&features, 0), [3231377769, 3231136873, 3230885562, 3230697871]);
        assert_eq!(pick(&features, 50), [3222107262, 3224351019, 3229680623, 3233106860]);
        assert_eq!(pick(&features, 100), [0, 0, 0, 0]);
        // Time-major carries the same values in the layout the graph reads.
        let time_major = features.time_major();
        for m in 0..4 {
            assert_eq!(time_major[50 * 128 + m].to_bits(), features.data[m * 101 + 50].to_bits());
        }
    }

    /// The values the speaker embedder's own frontend produced on the
    /// reference signal before it moved here (TitaNet's 80 bins over 7600 Hz).
    #[test]
    fn kaldi_matches_the_embedder_reference() {
        let frontend = tita();
        assert_eq!(frontend.num_frames(399), 0);
        let features = frontend.compute(&signal()).unwrap();
        assert_eq!((features.num_frames, features.num_valid), (98, 98));
        assert_eq!(pick(&features, 0), [3196413215, 1058060832, 3185850730, 1042585802]);
        assert_eq!(pick(&features, 50), [3196321335, 3218139609, 1067661035, 1065396230]);
        assert_eq!(pick(&features, 97), [3214984102, 3204805364, 3200206599, 3214574988]);
    }

    #[test]
    fn kaldi_audio_shorter_than_a_frame_yields_no_frames() {
        let features = tita().compute(&vec![0.0; 399]).unwrap();
        assert_eq!((features.num_frames, features.data.len()), (0, 0));
    }

    #[test]
    fn streaming_offline_refuses_empty_audio_and_zeroes_its_tail() {
        assert!(diar().compute(&[]).is_err());
        let features = diar().compute(&vec![0.0; 16_000]).unwrap();
        assert_eq!((features.num_frames, features.num_valid), (101, 100));
        let frame = |t: usize| {
            (0..features.num_mels)
                .map(|m| features.data[m * features.num_frames + t])
                .collect::<Vec<_>>()
        };
        assert!(frame(100).iter().all(|&x| x == 0.0));
        assert!(frame(99).iter().all(|x| x.is_finite()));
    }

    #[test]
    fn time_major_transposes() {
        let features = MelFeatures {
            data: vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0],
            num_mels: 2,
            num_frames: 3,
            num_valid: 3,
        };
        assert_eq!(features.time_major(), vec![1.0, 4.0, 2.0, 5.0, 3.0, 6.0]);
    }

    #[test]
    fn a_non_positive_log_floor_is_rejected() {
        assert!(MelFrontend::new(MelConfig {
            log_floor: 0.0,
            ..MelConfig::default()
        })
        .is_err());
    }
}
