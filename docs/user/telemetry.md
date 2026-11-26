# Diagnostics and telemetry in this fork

This fork disables telemetry uploads in the CLI, desktop, web, and mobile apps.
The rule is part of the application: environment variables, saved preferences,
managed policies, and configured receiver credentials cannot turn uploads on.
It applies to new builds; an already installed older version keeps its previous
behavior until updated.

## Product usage events

Product usage events are not queued or sent. The server does not create an
analytics install ID, and clients do not send analytics account or device IDs.
Client names and device information used to identify **Authorized clients** remain
part of normal access management.

## Disable telemetry

No setup is needed in this fork. Mobile crash reporting is excluded from the
native app, and the app does not register its JavaScript crash handler. Connection
traces stay off even when an older installation saved an enabled preference.

## Relay connection diagnostics

Relay connection traces are not exported. Local connection logs remain available
for troubleshooting your own environments.

## Agent feedback

Ask your agent to report a T3 Code bug or missing capability to the T3 team. Choose how reports are sent in **Settings → Maintenance → Agent feedback**.

- **When I ask** (default) shows you a report when you ask for one. Nothing is sent until you approve it.
- **Off** disables feedback tools and `t3 feedback`.
- **Automatic** also lets agents report T3 Code problems on their own. These reports can include the problem kind, tool or command name, error code, provider, and model. They exclude report and conversation text. This mode enables `t3 feedback` CLI reporting (up to 10 reports per hour).

Approval cards show exact payloads (expected/actual/workaround, turn outline with no text, and optional **Include the conversation** up to 16 KB). File paths, usernames, hostnames, git remotes, and secret-like strings are scrubbed before saving, and reports use one-off random IDs. Inspect local reports with `t3 feedback list [--json]`.

## Agent activity for mobile notifications

**Publish agent activity**, mobile notifications, and live activities are separate
features that continue to work when configured. They send the information needed
for those features to the selected notification service.

## Export diagnostics to your own OpenTelemetry receiver

External OTLP exports of traces, metrics, and logs are disabled, including exports
to a receiver you configured yourself. Old endpoint settings are ignored.

Local logs, trace files, crash details logged locally, and CPU/memory diagnostics
remain available under **Settings → Maintenance → Diagnostics** and `t3 trace`.
These controls apply to T3 Code itself; provider CLIs and other applications have
their own telemetry settings.
