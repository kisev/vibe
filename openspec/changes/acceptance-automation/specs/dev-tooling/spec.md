# Spec Delta

## ADDED Requirements

### Requirement: Console acceptance under the task facade

The Taskfile SHALL expose `accept:console` and `accept:server-contract`. The first builds the application in console mode and runs the scenario project; the second checks a built server's residency answers and diarization dispatch. Both SHALL run on a development host and on CI runners, including a Windows runner, and neither SHALL need a window or the profile of the person who owns the host.

#### Scenario: A local run

- **WHEN** a contributor runs `task accept:console`
- **THEN** no window appears, the run uses only its own data root, and a missing binary is named instead of skipped

#### Scenario: A CI run

- **WHEN** the acceptance job runs on each platform runner
- **THEN** the console scenarios and the server contract pass, or the failure names the scenario and the received answer

### Requirement: No automated GUI acceptance

The repository SHALL NOT contain a harness, spec or script that launches the installed application, drives its windows, or runs acceptance against the profile of the person who owns the host. An agent SHALL NOT run acceptance on a person's desktop host. Browser-mode specs of the built web bundle are frontend checks with a mocked backend: they are not acceptance and SHALL NOT close a by-hand task.

#### Scenario: A harness that opens the application

- **WHEN** a change proposes a harness that starts the GUI or uses the signed-in person's data
- **THEN** it is rejected in review, and the check is written as a console scenario or as a by-hand task

#### Scenario: An agent on a person's machine

- **WHEN** an agent is asked for acceptance on the host a person works at
- **THEN** it runs nothing there beyond the builds that person asks for and points to the console acceptance instead

### Requirement: By-hand acceptance is recorded and stays open

Every check that only a person can make SHALL be written in its change as an open task naming what to do and what is expected. It SHALL be marked done only with the person's reported result and its date. An automated run's output SHALL be recorded separately, as automated evidence, and SHALL NOT mark a by-hand task done.

#### Scenario: Automated evidence for a by-hand check

- **WHEN** a console scenario covers the behaviour behind a by-hand task
- **THEN** the evidence is added to the task's note and the task stays open

#### Scenario: The person reports

- **WHEN** the person reports the result of a by-hand check
- **THEN** the task is marked done with the result and the date
