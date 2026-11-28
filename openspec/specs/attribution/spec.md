# attribution Specification

## Purpose

The fork credits the original Vibe project and its author wherever a person first meets the app: the repository, the site and the in-app settings. The credit is a factual link to the upstream work, not a claim of affiliation. Behind the brief credits, a full acknowledgments section names everything the app builds on: the original project, every dependency, and every distributed model.

## Requirements

### Requirement: Every first surface credits the original project

The README, the website footer and the app's General settings SHALL name the original Vibe project and its author, and SHALL link to the original repository and author profile.

#### Scenario: A reader opens the repository

- **WHEN** a person reads the README
- **THEN** a visible Credits section names the original project and @thewh1teagle, and links to both

#### Scenario: A visitor reaches the site

- **WHEN** a person opens any page of the site
- **THEN** the footer states that the project is based on the original Vibe by @thewh1teagle and links to it

#### Scenario: A user opens the app settings

- **WHEN** a person opens Settings → General
- **THEN** the credit is visible with a working link, next to the project and report actions

### Requirement: The credit is thanks, not a claim of affiliation

The wording SHALL describe the relationship accurately — based on, continues — and SHALL NOT suggest that the original author endorses or maintains this fork.

#### Scenario: The wording is read

- **WHEN** the credit is displayed on any surface
- **THEN** it says the fork is based on the original project and thanks its author, without implying endorsement

### Requirement: A full acknowledgments section credits everything the app builds on

The site SHALL provide a full acknowledgments section, reachable from the brief credits, that names the original Vibe project and its author, and every project the application depends on and every model it distributes or downloads, each with its upstream address and license.

#### Scenario: Opening the acknowledgments section

- **WHEN** a person follows the link from the footer credit
- **THEN** the section lists the original project, the dependencies and the models

#### Scenario: A dependency is named

- **WHEN** the app ships a third-party crate or model
- **THEN** the section names that project with its address and license
