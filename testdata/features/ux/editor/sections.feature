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

  @ux-editor-002
  Scenario: Browse and search readable files without replacing a draft or review
    Given a reader can see only the projects namespace
    When the reader filters the file tree or searches by words or meaning
    Then only readable saved files appear, including those beyond the first page
    And full text remains available without the semantic model
    When a writer or reviewer previews a related file
    Then the draft, change reason, proposal selection and unsent comment survive
    And locking clears results and prevents late replies from restoring them

  @ux-editor-003
  Scenario: One human admin token works across Editor, Proposals and Admin
    Given LAN setup is enabled and no human administrator exists
    When the operator claims the human token without an existing administrator token
    Then setup closes and the token is shown only once
    And the stored roles and namespace grants determine access to Editor, Proposals and Admin
    And there is no separate password, cookie or browser storage
    And rotation invalidates only the old human token
