# Requirements Document

## Introduction

`drill-engine` is the backend of the Nightmare Drill (M8). A signed-in user picks one of three scenarios, each a retelling of a public postmortem, and starts a drill. The Drill_Engine breaks the demo checkout for real (AWS FIS or the fault switch) while load gen keeps traffic flowing. The core then pages as for any incident. Ending the fault lets the alarm return to OK. Every run stops safely on its own. The Drill_Engine lives in `demo-harness/`, with its own table and HTTP API deployed by `infra/demo`. It never touches the core table, the core API or the contract. Scores are the incident's own MTTA, MTTR and escalations, so the engine computes none. Source: `docs/briefs/m8-drill-engine.md`; infra names: `docs/briefs/m8-drill-engine-infra.md`.

## Glossary

- **Drill_Engine**: The demo-side drill backend: Drill_API, Drill_Worker and Drill_State_Machine.
- **Drill_API**: The HTTP handler behind the JWT routes (`/v0/web/drills…`) and the IAM routes (`/v0/drills…`).
- **Drill_Worker**: The Lambda that performs one step of a run per call.
- **Drill_State_Machine**: The Step Functions Standard machine that drives a run through its phases.
- **Scenario**: One JSON file in `demo-harness/scenarios/`: text, postmortem link, maximum duration and fault.
- **Fault_Kind**: `fis` (FIS Lambda actions on checkout) or `flag` (the existing fault switch).
- **Run**: One execution of a Scenario, stored as a Run_Record.
- **Phase**: `warming`, `injecting`, `recovering` or `done`.
- **End_Reason**: `ended`, `max_duration`, `safety_alarm` or `failed`.
- **Page_Alarm**: The demo composite alarm that pages the core.
- **Safety_Alarm**: The account-level Lambda concurrency alarm that stops a drill.
- **End_Fault**: The user action that stands for "the on-call fixed it".
- **Channel**: Who started a Run: `web` (JWT route) or `script` (IAM route).
- **Failure_Code**: Why a Run ended `failed` after a step error: `fault_start_denied`, `fault_start_failed` or `worker_error`.

## Requirements

### Requirement 1: Scenario files

**User Story:** As the owner, I want scenarios to be plain data, so that moving a scenario between FIS and the fault switch changes no code.

#### Acceptance Criteria

1. THE Drill_Engine SHALL ship exactly three Scenarios: `the-regex` (order 1), `the-slow-morning` (order 2) and `the-silence` (order 3).
2. THE Scenario file SHALL hold `id`, `order`, `title`, `postmortem` (company, date, https url), `breaks`, `story`, `intro`, `maxDurationSeconds` and `fault`.
3. THE Scenario `story` and `intro` SHALL be plain text without `<` or `>`, in English, and SHALL name no individual.
4. THE Scenario `intro` SHALL be under 80 words and the `story` SHALL be 2 to 3 sentences.
5. WHERE `fault.kind` is `fis`, THE Scenario SHALL list actions with a unique `name`, an `action`, an ISO 8601 `duration`, a string `parameters` map and an optional `startAfter` list of action names.
6. WHERE `fault.kind` is `flag`, THE Scenario SHALL give a fault switch `mode`, a `rate` from 0 to 1 and an optional `latencyMs`.
7. WHERE `fault.kind` is `fis`, THE Scenario `maxDurationSeconds` SHALL equal the experiment's total length.
8. THE Scenario ids and `order` values SHALL be unique across files.
9. THE Scenario `maxDurationSeconds` SHALL be 180 for every Scenario, and no FIS action chain SHALL be longer than 3 minutes.

### Requirement 2: Start a drill

**User Story:** As a judge or operator, I want to start a drill and get a clear answer, so that I know whether it began or why not.

#### Acceptance Criteria

1. WHEN a start request names a known Scenario and no refusal applies, THE Drill_API SHALL create a Run in phase `warming`, start the Drill_State_Machine and return 202 with the Run.
2. IF another Run is active, THEN THE Drill_API SHALL return 409 with code `busy` and create no Run.
3. IF the Page_Alarm is in ALARM, THEN THE Drill_API SHALL return 409 with code `alarm_active` and create no Run.
4. IF the number of Runs started since 00:00 UTC is at least `DRILL_DAILY_LIMIT` (default 20), THEN THE Drill_API SHALL return 429 with code `daily_limit` and create no Run.
5. IF the Scenario id is unknown, THEN THE Drill_API SHALL return 400 with code `unknown_scenario` and create no Run.
6. WHEN two start requests arrive at the same time, THE Drill_API SHALL accept at most one of them.
7. IF the Drill_State_Machine cannot be started, THEN THE Drill_API SHALL release the lock, mark the Run `done` with End_Reason `failed` and return 5xx.
8. IF the lock of an earlier Run has passed its expiry time, THEN THE Drill_API SHALL treat the lock as free.

### Requirement 3: Run phases

**User Story:** As an operator, I want a drill to follow fixed phases, so that scores are fair and repeatable.

#### Acceptance Criteria

1. WHEN a Run starts, THE Drill_Worker SHALL turn the load gen schedule on and keep the Run in `warming` (the starting phase) for 3 seconds.
2. WHEN the first tick at or after 3 seconds of `warming` occurs, THE Drill_Worker SHALL start the fault (FIS StartExperiment or the fault switch write) and move the Run to `injecting`, about 3 to 5 seconds after the start request.
3. WHILE a Run is `injecting`, THE Drill_Worker SHALL check the End_Fault request, the Safety_Alarm, the maximum duration and the FIS experiment state about every 10 seconds.
4. WHEN an `injecting` Run meets an end condition, THE Drill_Worker SHALL remove the fault and move the Run to `recovering`.
5. WHILE a Run is `recovering`, THE Drill_Worker SHALL wait for the Page_Alarm to return to OK, for at most 240 seconds.
6. WHEN the Page_Alarm is OK or the 240 seconds have passed, THE Drill_Worker SHALL turn the load gen schedule off, release the lock and move the Run to `done`.
7. THE Drill_Worker SHALL NOT turn the load gen schedule off while the Page_Alarm is in ALARM and the 240 seconds have not passed.
8. THE Drill_Engine SHALL record the time each Phase started.
9. WHEN a Run starts, after turning the load gen schedule on, THE Drill_Worker SHALL invoke the load gen function once, asynchronously.
10. IF the load gen invoke fails, THEN THE Drill_Worker SHALL log the failure and continue the Run.
11. WHERE no load gen function is configured, THE Drill_Worker SHALL skip the invoke without error.
12. WHERE the Fault_Kind is `fis`, THE Drill_Engine fault SHALL take effect on checkout within the FIS extension poll interval (at most 15 seconds) after the fault start, so the first checkout errors come about 5 to 20 seconds after the start request.

### Requirement 4: Fault injection

**User Story:** As the owner, I want both fault kinds to work through one engine, so that a scenario can move between them as data.

#### Acceptance Criteria

1. WHERE the Scenario `fault.kind` is `fis`, THE Drill_Worker SHALL start the FIS experiment from the template of that Scenario and record the experiment id.
2. WHERE the Scenario `fault.kind` is `flag`, THE Drill_Worker SHALL write the fault switch with the Scenario `mode`, `rate`, `latencyMs` and `until` equal to the fault start plus `maxDurationSeconds`.
3. WHEN the fault is removed and the kind is `fis`, THE Drill_Worker SHALL stop the experiment if it is still running.
4. WHEN the fault is removed and the kind is `flag`, THE Drill_Worker SHALL write a flag that is already expired.
5. THE Drill_Worker SHALL NOT change checkout, catalog, load gen or fault switch code.
6. IF an FIS experiment ends on its own while `injecting`, THEN THE Drill_Worker SHALL move the Run to `recovering` with End_Reason `max_duration`.
7. IF the fault injection step is retried, THEN THE Drill_Worker SHALL NOT leave more than one running experiment for the Run.
8. IF the FIS experiment ends in state `failed` while `injecting`, THEN THE Drill_Worker SHALL move the Run to `recovering` with End_Reason `failed`.

### Requirement 5: End fault

**User Story:** As an on-call, I want to end the fault once I have fixed the cause, so that the incident can close.

#### Acceptance Criteria

1. WHEN End_Fault is requested for a `warming` Run, THE Drill_Engine SHALL inject no fault, move the Run through `recovering` (no fault removed) to `done`, and set End_Reason `ended`.
2. WHEN End_Fault is requested for an `injecting` Run, THE Drill_Engine SHALL move the Run to `recovering` with End_Reason `ended` at the next tick (at most 10 seconds), plus the FIS ramp-down (at most 20 seconds).
3. WHEN End_Fault is requested for a `recovering` or `done` Run, THE Drill_API SHALL change nothing and return the current Run.
4. IF the Run id does not exist, THEN THE Drill_API SHALL return 404 with code `not_found`.
5. THE Drill_API SHALL accept End_Fault from any signed-in user, whatever their group.
6. IF End_Fault is accepted while a worker step is running, THEN THE Drill_Engine SHALL still end the Run at the next tick.

### Requirement 6: Safe stop and cleanup

**User Story:** As the owner, I want every drill to stop on its own, so that no fault or load gen is left running.

#### Acceptance Criteria

1. WHEN an `injecting` Run reaches `maxDurationSeconds` since fault start, THE Drill_Worker SHALL remove the fault with End_Reason `max_duration`.
2. WHEN the Safety_Alarm is in ALARM during `warming` or `injecting`, THE Drill_Worker SHALL remove the fault with End_Reason `safety_alarm`.
3. IF any step of a Run fails, THEN THE Drill_Engine SHALL set End_Reason `failed` and run cleanup: stop the experiment, clear the fault switch, turn load gen off and release the lock.
4. THE cleanup SHALL attempt every action even when an earlier action fails.
5. IF the Run has reached `done`, THEN THE Drill_Engine SHALL NOT leave a fault on, a running experiment, an enabled load gen schedule or a held lock.
6. THE Drill_Engine SHALL keep the first End_Reason set for a Run.
7. WHILE a Run is `warming` and the Safety_Alarm or an End_Fault ends it, THE Drill_Engine SHALL still run the load gen and lock cleanup.
8. IF cleanup finds no stored experiment id for an `fis` Run, THEN THE Drill_Engine SHALL stop the running experiments of the drill templates tagged with the Run id.
9. WHEN cleanup sets End_Reason `failed` after a step error, THE Drill_Engine SHALL also set the Failure_Code from where the error happened: `fault_start_denied` for an access error while starting the fault, `fault_start_failed` for any other error while starting the fault, `worker_error` for any other step error or when no error is available.
10. THE Drill_Engine SHALL keep the first Failure_Code set for a Run, and a Run whose End_Reason was set earlier (for example `ended`) SHALL never get a Failure_Code.

### Requirement 7: Run record and read routes

**User Story:** As the web, I want one reply to show and match a Run, so that I need no second request.

#### Acceptance Criteria

1. THE Run_Record SHALL hold run id, scenario id, phase, End_Reason, requested, fault start, fault end and ended times (UTC ISO), the Page_Alarm ARN, the experiment id for `fis`, the Channel and, when set, the Failure_Code.
2. THE Run_Record SHALL NOT hold a user name, email or token.
3. THE Run reply SHALL include the run id, scenario id, phase, End_Reason when `done`, the Failure_Code when set, the start time of each Phase, `endRequested` (the time End_Fault was accepted, or none), `latestFaultEnd` and the Page_Alarm ARN.
4. WHEN a list request is received, THE Drill_API SHALL return the latest Runs newest first, with the active Run first, for a `limit` of at most 20.
5. WHEN a single Run is requested by id, THE Drill_API SHALL return it, or 404 `not_found`.
6. THE Run_Record SHALL expire 90 days after it ends.
7. THE Drill_API error replies SHALL carry a stable `code`: `busy`, `alarm_active`, `daily_limit`, `unknown_scenario` or `not_found`.
8. THE Run reply `latestFaultEnd` SHALL be the fault start plus `maxDurationSeconds`, and while `warming` the requested time plus 3 seconds plus `maxDurationSeconds`, never empty.

### Requirement 8: Scenario list and intro audio

**User Story:** As a judge, I want to read the story and hear The Operator's intro before I start.

#### Acceptance Criteria

1. WHEN a scenario list is requested, THE Drill_API SHALL return every Scenario field except the `fault` parameters, plus `kind` and `maxDurationSeconds`, ordered by `order`.
2. WHEN an intro is requested for a known Scenario, THE Drill_API SHALL return `audio/mpeg` spoken by Polly with the voice in the core Voice_Config parameter.
3. THE Drill_API SHALL cache each intro in memory per Scenario.
4. IF the Scenario id is unknown, THEN THE Drill_API SHALL return 404 with code `not_found`.
5. IF the voice parameter or Polly is unavailable, THEN THE Drill_API SHALL return 502 and leave the list and run routes working.

### Requirement 9: Access

**User Story:** As the owner, I want judges and operators to share drill rights, bounded by the backend.

#### Acceptance Criteria

1. THE Drill_API SHALL require a valid core Cognito JWT on `/v0/web/drills…` and IAM authorization on `/v0/drills…`.
2. THE Drill_API SHALL NOT check the user's group.
3. WHEN a Run is started through the IAM route, THE Drill_API SHALL record the Channel `script`.
4. THE Drill_API IAM routes SHALL offer the same start, end, list and get as the JWT routes.

### Requirement 10: Plugin boundary and scores

**User Story:** As the owner, I want the drill to be a removable prop, so that the core stays a real tool.

#### Acceptance Criteria

1. THE Drill_Engine SHALL NOT add a field to the incident event or write to the core table.
2. THE Drill_Engine SHALL NOT compute MTTA, MTTR or an escalation count.
3. THE Run reply SHALL give what the web needs to match an incident: the Page_Alarm ARN and the fault start and end times.
4. WHERE the `demo-harness/` and `infra/demo` folders are removed, THE core SHALL still build and its tests SHALL still pass.
5. THE Drill_Engine SHALL NOT make the core aware that an incident is a drill.
