# Spec Delta

## ADDED Requirements

### Requirement: The delete command refuses paths outside the models folder

The delete command SHALL refuse any path whose parent is not the models folder, whatever the file's extension.

#### Scenario: A path outside the models folder

- **WHEN** a delete request names a file whose parent is not the models folder
- **THEN** the command refuses it, whatever the file's extension

### Requirement: A failed download is reported as a failure

A download that does not finish SHALL be reported to the caller that waited for it, so a setup or settings flow does not continue as if the model were installed.

#### Scenario: The model download fails during setup

- **WHEN** the model or the VAD download fails
- **THEN** the flow stops with an error at the point the user is looking at, and does not proceed to the next step

## MODIFIED Requirements

### Requirement: Per-quant state and actions in the selector

The quantization selector SHALL show each quantization's install state and size, and SHALL offer the per-file action inline: a check when the file is on disk, a download button for a quant that is not, and a one-click delete for one that is (model files are re-downloadable). The model-level delete removes every downloaded copy after a confirm click. The active model's files SHALL NOT be deletable: the card-level and per-quant delete actions are unavailable, with the reason shown on the control.

#### Scenario: Acting on a quant in the selector

- **WHEN** the user downloads or deletes from a selector item
- **THEN** the action runs and the selection does not change

#### Scenario: Deleting a model

- **WHEN** the user confirms a delete on a card, or clicks delete on a quant item
- **THEN** the file is removed from disk and the list refreshes

#### Scenario: The active model's card

- **WHEN** a card belongs to the active model
- **THEN** its delete actions are unavailable, and the reason is shown on the control

#### Scenario: Deleting the active model

- **WHEN** a delete of the active model is attempted anyway
- **THEN** the file stays on disk and the active selection is unchanged
