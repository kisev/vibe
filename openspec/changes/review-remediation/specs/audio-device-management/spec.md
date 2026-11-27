# Spec Delta

## ADDED Requirements

### Requirement: An explicit no-device choice is a stored value

The application SHALL distinguish "nothing stored" from "no direction chosen". For each direction — input and output — a stored empty device list SHALL mean the user chose not to record that source, and SHALL NOT resolve to the system default device, while an absent or null selection SHALL mean the system default applies.

#### Scenario: The picker's "None" survives a restart

- **WHEN** a user chooses "None" for the input direction and restarts the app
- **THEN** the picker shows "None" and the recording starts without that source, rather than with the system default

#### Scenario: Nothing stored

- **WHEN** no selection has ever been stored for a direction
- **THEN** the system default device is offered, and choosing "None" from then on is stored as an explicit empty list

### Requirement: A hidden device stays selectable

Hiding a device SHALL NOT drop its stored selection. A stored name the user has hidden SHALL resolve to no selection — it is neither the active device nor an unavailable pin — and the surface that hides it SHALL name it with a restore entry. A device that is merely absent, not hidden, SHALL keep its unavailable pin instead of silently switching.

#### Scenario: The stored device is later hidden

- **WHEN** the device in use is hidden from the picker
- **THEN** it stops being the active device without becoming an unavailable pin, and the hidden section names it as the stored selection

#### Scenario: Restoring the hidden device

- **WHEN** the user selects the hidden device's entry
- **THEN** the device is unhidden and the stored selection is restored to it, a still-absent one becoming the unavailable pin

#### Scenario: A fresh start without the device

- **WHEN** the stored device is absent and not hidden
- **THEN** its pin stays as an unavailable entry, and the picker does not silently switch to another device
