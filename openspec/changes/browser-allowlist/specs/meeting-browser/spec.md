# Spec Delta

## MODIFIED Requirements

### Requirement: Browser hosts are configurable

Settings SHALL list the hosts the browser may load and let the user add and remove them. Matching is by host name over https, an entry covering its subdomains; any other host is refused and recorded blocked. The list starts empty; `meeting.browserHosts` migrates once. A blocked host is recorded once, and under strict every resource from an unlisted host is refused too. Settings SHALL show blocked hosts with an Allow action and suppress Vibe's external call prompt while a browser window is open.

#### Scenario: An allowlisted host

- **WHEN** the user opens `https://meet.example.com/room/1` with `example.com` allowed
- **THEN** the page loads, and resources from `example.com` and its subdomains load too

#### Scenario: Adding a host

- **WHEN** the user adds a host
- **THEN** links on that host, and on its subdomains over https, load in the browser

#### Scenario: Removing a host

- **WHEN** the user removes a host
- **THEN** its next navigation is refused and the host appears among the blocked hosts with an Allow action

#### Scenario: A navigation outside the list

- **WHEN** a link points at a host that is not allowed
- **THEN** the browser refuses the navigation and records the host

#### Scenario: A resource outside the list

- **WHEN** the strict policy is active and an allowed page requests a script or image from another origin
- **THEN** the request is refused, and that origin appears in the blocked list once

#### Scenario: Allowing a blocked host

- **WHEN** the user presses Allow on a blocked host
- **THEN** the host joins the allowlist, disappears from the blocked list, and the open page reloads

### Requirement: A policy change applies to open windows

The policy SHALL have two modes, `strict` (the default) and `trusted-site`. Under `strict`, every origin — navigation and resource alike — must be on the allowlist; under `trusted-site`, a page on an allowed host may load resources from anywhere, while navigation still requires the allowlist. Changing the mode SHALL affect an open window on its next request, without reopening it.

#### Scenario: The default is strict

- **WHEN** the app starts with no stored policy
- **THEN** every origin is checked, and blocked hosts are listed in the chrome and in Settings

#### Scenario: Trusted-site loads a CDN

- **WHEN** the policy is trusted-site and the user opens a page on an allowed host whose scripts come from another origin
- **THEN** the page loads fully and nothing is added to the blocked list

#### Scenario: Navigation stays gated

- **WHEN** the policy is trusted-site and a link points at a host outside the allowlist
- **THEN** the navigation is refused as in strict mode

#### Scenario: Switching to trusted-site

- **WHEN** the policy changes to `trusted-site` while a page is open
- **THEN** the page's resources stop being filtered immediately

### Requirement: The blocked list grows the chrome instead of a popup

The chrome SHALL show blocked hosts inside the chrome webview: pressing the shield grows it by one fixed blocked-list region height and shrinks the page below, and pressing again restores the toolbar. The region SHALL scroll past a handful of hosts so the list is never clipped. It SHALL offer an Allow action per blocked host while strict is active, and SHALL be hidden when nothing is blocked or the policy is trusted-site.

#### Scenario: Opening the blocked list

- **WHEN** the shield is pressed
- **THEN** the chrome grows by the blocked-list region height, the blocked hosts with their Allow buttons are shown in the region, and the page occupies the remaining height

#### Scenario: Closing the list

- **WHEN** the list is closed
- **THEN** the chrome returns to its toolbar height and the page takes the space back

#### Scenario: Unblocking from the browser

- **WHEN** resources of the open page were blocked and the user allows one of the listed hosts in the chrome
- **THEN** the host joins the allowlist, leaves the blocked list, and the page reloads

#### Scenario: Nothing blocked

- **WHEN** no host is blocked or the policy is trusted-site
- **THEN** the chrome shows no blocked-hosts control
