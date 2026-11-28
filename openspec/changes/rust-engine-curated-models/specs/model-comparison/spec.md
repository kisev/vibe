# Spec Delta

## MODIFIED Requirements

### Requirement: Sequential runs with timing

The comparison SHALL transcribe the same input on each selected model one after another, one model loaded at a time, and SHALL report the wall-clock processing time of every completed run. Every run of one comparison SHALL use identical transcription options — language, the selected VAD model, and the same speaker separation when enabled — so only the model differs.

#### Scenario: Order of runs

- **WHEN** a comparison starts on models A, B, C
- **THEN** the runs execute one after another, each reporting progress, and no model is loaded while another runs

#### Scenario: Per-model timing

- **WHEN** a run finishes
- **THEN** the section shows that model's processing time alongside its name

#### Scenario: An engine that requires VAD

- **WHEN** a selected model cannot plan its input without a VAD model
- **THEN** its run supplies the selected VAD model — the same choice for every run of the comparison — and completes, while models that do not require one run with the plain options

#### Scenario: Speaker separation

- **WHEN** the diarization model is installed and usable, and the section's speaker-separation switch is on
- **THEN** every run of the comparison passes that model and its transcript lines carry the speaker, and when the switch is off or the model is missing every run is plain transcription
