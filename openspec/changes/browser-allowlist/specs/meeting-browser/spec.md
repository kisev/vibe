# Spec Delta

## MODIFIED Requirements

### Requirement: Browser hosts are configurable

Settings SHALL list the hosts the embedded browser may load and SHALL let the user add and remove hosts. Matching SHALL be by host name over https, an entry covering its subdomains: a page loads only when its host, or a subdomain of it, is in the allowlist, and navigation to every other host SHALL be refused and the host recorded as blocked. The list SHALL start empty — no seeded defaults — with the previous `meeting.browserHosts` value migrated once. A blocked host SHALL be recorded once, however many of its requests are refused, and under the strict policy every resource request from a host outside the list SHALL be refused as well. Settings SHALL also show the unique blocked hosts, each with an Allow action that adds the host to the allowlist and reloads the page. While any browser window is open, Vibe SHALL suppress its own external call prompt.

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

The policy SHALL have two strictness modes, `strict` and `trusted-site`, with `strict` as the default. Under `strict`, every origin, navigation and resource alike, must be on the allowlist. Under `trusted-site`, a page opened on an allowlisted host may load its resources from anywhere, while navigation still requires the allowlist. No mode SHALL drop the navigation allowlist. Changing the policy SHALL affect the window that is already open, without closing and reopening it: the next request follows the new mode.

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

The chrome SHALL show blocked hosts in a region that is part of the chrome webview: pressing the shield grows the chrome by one fixed blocked-list region height and shrinks the page below it, and pressing again restores the toolbar. The region is tall enough for a handful of hosts and scrolls past that, so the list SHALL never be clipped by the page. While the strict policy is blocking a host, the region SHALL offer each blocked host an Allow action of its own, so unblocking never requires a trip to Settings; allowing a host adds it to the allowlist and reloads the page. The region SHALL be hidden when nothing is blocked or the policy is not strict.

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
