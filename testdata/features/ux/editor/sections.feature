Feature: Navigation, Markdown editing and proposal review

  @ux-navigation-001
  Scenario: Section links keep their order and mark the current page
    Given a visitor opens Graph, Editor, Proposals or Admin
    Then the same four sections appear in that order, separate from local controls
    And unavailable sections have no destination
    When the visitor switches between Editor and Proposals or uses Back and Forward
    Then the current section changes without discarding the draft or review comment
    And leaving the access manager locks it

  @ux-editor-001
  Scenario: Writers propose Markdown changes and curators review and apply them separately
    Given a writer opens a Markdown file within their grants
    When the writer reviews a highlighted diff and submits a proposal
    Then the saved file stays unchanged until a curator approves and applies the proposal
    And a second reviewer cannot act on a stale decision
    And a correction creates a new proposal
    And retrying an interrupted application reuses the operation key
    And locking clears the document and prevents delayed replies from restoring it
