# Spec Delta

## ADDED Requirements

### Requirement: The review budget grows with the range

The time budget of one review round SHALL grow with the number of commits in the range: fifteen minutes for up to five commits, and two more minutes per commit past the first five. A range SHALL be reviewed to a verdict within that budget rather than refused for its length; a review that still does not complete within it SHALL refuse the push as a timeout.

#### Scenario: A long unpushed range

- **WHEN** a range holds twenty commits
- **THEN** each review round is budgeted forty-five minutes, and the range is reviewed to a verdict within that budget

#### Scenario: A short range

- **WHEN** a range holds up to five commits
- **THEN** each review round is budgeted fifteen minutes, as before

#### Scenario: A review that outgrows its budget

- **WHEN** the review does not complete within the budget that grew with its range
- **THEN** the push is refused with `review NOT run` naming the timeout
