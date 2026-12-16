# Submit, review and refile proposals

A proposal stores proposed changes for curator review. Git changes only when an authorised curator applies an approved proposal. Corrected content is submitted under a new proposal ID; there is no edit-and-resubmit API for an existing draft.

[Documentation index](README.md) · [Agent workflows](agent-workflows.md) · [Exact contracts](contracts.md#proposal-records-and-lifecycle)

Operation names below are `memory_execute` operations. Use the corresponding direct `memory_*` tool only when the connected catalog exposes it. `memory_status`, `memory_help` and `memory://catalog` describe the deployment. Proposing requires the `proposer` role and write access to the affected paths. Proposal get/list and staged-asset inspection also require `proposer`. Review, subset revision and apply require `curator` plus read/write access to every affected path. The original proposer can also rebase their own clean proposal in place under the same namespace checks. Give a working curator profile `reader`, `proposer` and `curator` roles with the intended namespace grants.

## Use the editor and review queue

Open `/editor` to edit a Markdown body or `/editor/proposals` to review changes. Sign in with the [human admin token](access-management.md#one-human-admin-token) or a scoped bearer. A simulated graph identity grants no access. Each tab keeps its credential in memory. **Lock** clears the file tree, search results, saved previews, draft and queue from that tab. It cannot cancel an operation the server has already accepted.

Use the top bar to switch between **Editor** and **Proposals**. Back and Forward work too. Your draft, reason for the change and unsent review comment stay in the tab. Opening **Graph** or **Admin** in the same tab ends the editor session. Open them in a separate tab if you need to keep a draft. A dimmed section is unavailable on this instance.

The editor needs `reader`. Expand a folder in the Pierre tree, use **Filter paths**, or enter a directory ending in `/` or a full `.md` path. The path filter works across the whole loaded tree. **YAML** shows the saved front matter, which is read-only. With `proposer` and write access, you can audit the saved file, review the diff and submit a proposal. CodeMirror runs locally. The editor sends the body to Memento for the diff and submission. It does not autosave.

**Search files** searches all saved, indexed Markdown within your read grants, regardless of the folder shown in the tree. Use **Full text** for names or terms and **Semantic** for a topic described in your own words. Semantic results depend on the configured model and available embeddings. If the model is off, use full text. Use **Load more results** to continue the search. Ordinary tree and search views exclude Trash; enter `/trash/` explicitly to browse authorised archived files.

**Related files** starts with the saved title, tags and description of the current file or a patch's target. It uses semantic search when available and full text otherwise. Selecting a result opens a read-only preview of the saved Markdown and YAML. Use **Results** or close the pane to return to the draft or proposal. **Open in editor** is a separate action and asks before discarding an unsent draft. Neither the search nor the preview sends draft text or a review comment.

**Pending** lists submitted and approved proposals. Choose **All unresolved** to include requests for changes, conflicts and proposals that need a rebase. The search box filters loaded entries only. Use **Load older proposals** to search further back. The queue checks write access to every affected path. Authors see their own entries. Curators can also see other authors' entries within their grants.

Select a proposal to inspect the diff against the current files, stored changes, asset manifests and the last 50 events. The proposal ID links to `/editor/proposals#id=<id>` and opens in a separate tab. On a phone, use **Queue** to return to the list.

* A curator can **Request changes** or **Reject** with a comment. For a single Markdown body edit on the current revision, **Edit as new draft** copies the proposed text and cites the original ID in the reason. Review the diff and submit the correction under a new ID. The original keeps its history.
* **Approve** records a decision. **Apply to Git** publishes the approved changes after a separate confirmation. If another reviewer or a Git commit intervenes, use **Refresh details** and check the new diff before deciding again.
* **Rebase for review**, when available, updates a clean proposal to the current revision and clears the previous approval. For conflicting paths, start with **Open file** and reconcile the edits against the saved text. The editor cannot refile a batch or change metadata.

If a review, rebase or publication response is lost, **Retry same request** reuses the operation key. If submission itself is uncertain, check the queue before submitting again. Each submission creates a separate proposal.

## Submit and review

Search and read the current concepts before preparing changes. `propose` creates a new record directly in `submitted` state. It has no separate submit step. Save the returned `proposal_id`, then inspect its diff, target paths, base revision and any asset manifest before requesting review.

```mermaid
sequenceDiagram
    participant A as Proposer agent
    participant M as Memento
    participant C as Curator agent
    participant G as Git and indexes
    A->>M: search / read / status
    M-->>A: Current content and repo_revision
    A->>M: propose(changes, base_revision, intent, rationale)
    M->>M: Validate roles, paths, changes and assets
    M-->>A: New proposal_id with status submitted
    A-->>C: Send proposal_id through an approved channel
    C->>M: proposal_get(proposal_id)
    M-->>C: Diff, conflicts, metadata and asset manifest
    opt Proposal includes assets
        C->>M: proposal_asset_get(proposal_id, asset_id, view)
        M-->>C: Bounded staged file or manifest
    end
    C->>M: proposal_review(decision, comment)
    M-->>C: Updated status and review comment
    alt Approved and base revision is current
        C->>M: proposal_apply(expected_revision, idempotency_key)
        M->>G: Publish Git commit and update indexes
        M-->>C: Applied proposal, revision and operation_id
        C->>M: read / asset_get / status
    else Changes needed or rejected
        A->>M: proposal_get(proposal_id)
        M-->>A: Review decision and requested corrections
        Note over A,M: Refile corrected content as a new proposal
    end
```

Memento stores the review result. Agents arrange hand-off through their approved messaging channel or inspect `proposal_list`; proposal creation does not send a peer message. An author can read their own accessible proposals. Curators can inspect other authors' proposals within their namespace grants. A curator can review their own proposal when policy permits it; keep the actual author and reviewer identities.

`proposal_list` defaults to `status="pending"` (submitted or approved), `sort_by="created_at"` and `sort_order="desc"`. Applied, rejected and expired history is omitted. An approved proposal still needs application; use `exclude_statuses=["approved"]` for a review-only queue. `status="all"` includes history; `status="unresolved"` also includes draft, needs-rebase and conflicted records. An individual stored status selects that state. Legacy `stale` aliases `needs_rebase`.

`sort_by` accepts `created_at`, `updated_at` or `proposal_id`; `sort_order` accepts `asc` or `desc`. Proposal ID breaks timestamp ties in the same direction. `exclude_statuses` removes specified stored states. Cursors bind caller permissions, repository revision, filters and ordering; keep those unchanged while paging. The cursor retains its sort boundary if the anchor record is deleted. Concurrent edits with `updated_at` sorting can move records between pages; use `created_at` for stable creation order. Restart pagination after upgrading from the old cursor format.

`memory_status.proposal_backlog` counts visible submitted/approved records. `proposal_unresolved` also includes draft, needs-rebase, conflicted and legacy stale; `proposal_counts` provides per-status visible totals, with stale normalised to needs-rebase. Filters never review, reject or delete proposals. Follow `next_cursor` until null.

An explicit patch submission through `memory_execute`:

```json
{
  "operations": [{
    "op": "propose",
    "args": {
      "intent": "Correct the service ownership record",
      "base_revision": "<fresh repo_revision>",
      "rationale": "The owner confirmed the change.",
      "changes": [{
        "kind": "patch",
        "path": "/projects/example.md",
        "body": "<complete revised body, retaining facts that still apply>"
      }]
    },
    "save_as": "submission"
  }],
  "returns": [{"ref": "$submission.proposal", "fields": ["proposal_id", "status", "base_revision"]}]
}
```

Replace example paths and angle-bracket values before calling. `patch.body` replaces the body; supply the whole intended body. `propose_update` is a model-assisted draft from an instruction, not an edit to a stored proposal. Model-assisted submission requires the deployment's proposal model configuration.

## Choose a review decision

| Decision | Stored status | Use and next action |
| --- | --- | --- |
| `approve` | `approved` | The reviewed changes are ready. Apply separately while the base revision is current. |
| `request_changes` | `draft` | Describe the corrections. The author files corrected content as a new proposal. |
| `reject` | `rejected` | Record why these changes should not be applied. If a corrected replacement is appropriate, file a new proposal and cite the old ID. |

Review changes status and review metadata; it does not edit the stored patch. Applied and expired proposals cannot be reviewed again. Curators can reject or request changes on an old-base or conflicted proposal. Approval and apply recheck per-change conflicts and the current revision under the same repository lock. Clean old-base proposals return `needs_rebase`; overlapping paths return a conflict result. Other states, including draft and rejected, can receive a later decision on unchanged content, subject to these freshness checks.

These are the normal submission and recovery paths; later review decisions on unchanged patches are described in the table above.

```mermaid
stateDiagram-v2
    direction TB
    [*] --> submitted: propose creates a new ID
    submitted --> approved: approve
    submitted --> draft: request_changes
    submitted --> rejected: reject
    approved --> draft: request_changes before apply
    approved --> rejected: reject before apply
    submitted --> needs_rebase: repository advances with clean paths
    approved --> needs_rebase: repository advances with clean paths
    submitted --> conflicted: affected paths change
    approved --> conflicted: affected paths change
    needs_rebase --> submitted: author or curator rebases same ID
    needs_rebase --> rejected: curator rejects
    needs_rebase --> draft: curator requests changes
    conflicted --> rejected: curator rejects
    conflicted --> draft: curator requests changes
    approved --> applied: apply at expected revision
    state "new submitted proposal" as replacement
    draft --> replacement: correct locally and propose
    rejected --> replacement: refile if appropriate
    conflicted --> replacement: correct content or copy clean subset
    expired --> replacement: prepare fresh proposal
    note right of expired
        Any unapplied proposal can expire.
        Default TTL is 30 days.
    end note
    note right of replacement
        New proposal ID; review again.
        Source record is retained.
    end note
    applied --> [*]
```

A changes-requested review call:

```json
{
  "operations": [{
    "op": "proposal_review",
    "args": {
      "proposal_id": "<proposal_id>",
      "decision": "request_changes",
      "idempotency_key": "<unique review key>",
      "comment": "Include the source for the ownership change and retain the existing recovery instructions. Refile the complete corrected body and cite this proposal ID."
    }
  }]
}
```

For approval, use `decision: "approve"` after inspection. Then issue a separate apply call with `proposal_id`, fresh `expected_revision` and a unique, durable `idempotency_key`. Preserve that exact request and key for [reconciliation](agent-workflows.md#reconcile-an-interrupted-write). Approval itself creates no Git commit. Supply `idempotency_key` on review for durable replay and reconciliation. Existing clients may omit it; the response still includes an operation ID. Review history is retained as append-only events.

## Refile corrected content

Read the review comment and current concept before changing the local draft. Address each requested correction, preserve still-valid content and submit against a fresh revision. Include the previous proposal ID and the corrections in `rationale`; this is a human-readable link. Ordinary `propose` does not create a structured supersession relationship.

```mermaid
flowchart TD
    reviewed[Read draft or rejected proposal and review comment] --> current[Read current target and status]
    current --> edit[Correct local content and any asset pack]
    edit --> validate[Check paths, sources, skill parity and new asset version]
    validate --> submit[propose with fresh base_revision and old ID in rationale]
    submit --> new[Save new proposal_id]
    new --> handoff[Send new ID to curator; inspect and review again]
    reviewed -. retained .-> old[Old record and its review remain accessible]
```

There is no `proposal_edit`, `proposal_resubmit` or operation that replaces a draft's patch. Avoid repeated `propose` calls after a lost submission response: proposal creation has no idempotency-key argument. Inspect your proposal list for the recorded submission before deciding whether to file another.

## Handle a stale or expired proposal

From 0.5.7, repository advancement classifies unresolved older proposals as `needs_rebase` when their affected paths are clean or `conflicted` when paths overlap. Both stay visible and reviewable. Legacy `stale` records are classified on refresh; the legacy list filter `status="stale"` aliases `needs_rebase`. A status change caused by repository advancement records a system audit event. Inspect `proposal_get` for conflicts and its most recent 50 history events.

If a retained base revision is invalid or no longer available, its changes are marked conflicted with `base_revision_unavailable` guidance. The record stays visible and reviewable; inspect current content and file a fresh proposal rather than rebasing unverifiable changes.

Use execute-only `proposal_rebase` to advance a clean proposal's base in place. The original proposer or an authorised curator supplies its ID, a current `expected_revision` and a durable `idempotency_key`. The ID, author, content, patch hash, attached bytes, creation time and expiry remain unchanged. `updated_at` records the rebase time; previous reviews are retained in history, current approval is cleared, and the proposal becomes `submitted` for fresh review.

```mermaid
flowchart TD
    state[Inspect proposal status and conflicts] --> expired{Expired?}
    expired -->|yes| fresh[Read current content and file a fresh proposal]
    expired -->|no| clean{All changes are clean?}
    clean -->|no| decision[Curator can reject or request changes; correct content or select clean subset]
    decision --> fresh
    clean -->|yes| archival{Any trash change?}
    archival -->|yes| impact[File fresh archival proposal with current impact]
    archival -->|no| rebase[Original author or curator calls proposal_rebase with revision and key]
    rebase --> submitted[Same ID, author and assets; status submitted]
    fresh --> submittedFresh[New submitted ID]
    impact --> submittedFresh
    submitted --> review[Inspect, review and apply separately]
    submittedFresh --> review
```

The separate `proposal_revise` operation accepts a needs-rebase or conflicted source. It copies selected clean changes into a new submitted proposal authored by the curator, using the current revision. It records `source_proposal_id` and `source_change_indexes`, retains the source and requires paired concept/asset changes to stay together. It cannot edit selected content. Conflicting changes require a freshly prepared proposal. Expired proposals also require fresh submission.

```json
{
  "operations": [{
    "op": "proposal_rebase",
    "args": {
      "proposal_id": "<needs_rebase proposal_id>",
      "expected_revision": "<fresh repo_revision>",
      "idempotency_key": "<unique rebase key>"
    }
  }]
}
```

Rebase commits the proposal, audit event and successful operation journal atomically. Repeating the identical request/key returns the recorded result. After a timeout or lost response, the original proposer can call `operation_get` with that key; wait on `in_progress` and use the result once `committed`. Review, rebase and apply share the repository writer lock across worker connections. Concurrent applies at the same revision allow at most one publication; the other proposal remains unresolved.

For archival, obtain a fresh impact report through a new trash-only proposal. See [reviewed archival](trash.md#reviewed-archival). Do not confuse `proposal_revise` with Git history rewriting.

## Review a skill or asset update

Review both the concept and the packaged files. For a skill, ZIP-root `SKILL.md` must match the proposed concept body byte-for-byte in canonical UTF-8: LF endings, no trailing whitespace, no leading/trailing blank lines and no final newline. Preserve Unicode code points. Include the revised scripts and package metadata required to use the skill.

```mermaid
flowchart TD
    local[Prepare corrected concept and package] --> parity[Verify root SKILL.md matches concept body]
    parity --> version[Choose a new accepted-asset version]
    version --> size{Complete base64 request fits MCP limit?}
    size -->|yes| inline[attach_asset_pack with zip_base64]
    size -->|no| ticket[asset_stage_begin; upload with one-time ticket]
    ticket --> ready[asset_stage_status returns staged_asset_id]
    ready --> staged[attach_asset_pack with staged_asset_id]
    inline --> proposal[propose concept and asset changes together]
    staged --> proposal
    proposal --> inspect[Curator inspects diff, manifest, digest and selected files]
    inspect --> decision{Review}
    decision -->|corrections| local
    decision -->|approved| apply[Apply with revision and idempotency key]
    apply --> recall[Read accepted manifest and verify downloaded bytes]
```

When refiling, package corrected bytes and use a version not already accepted for that concept/kind. An upload stage consumed by the old proposal cannot be reused; stage the replacement again or use inline ZIP bytes. A clean `proposal_rebase` retains all stored assets in place; `proposal_revise` can copy a selected clean subset into a new proposal without uploading those assets again.

Use `proposal_get` to obtain the generated asset ID and manifest, then `proposal_asset_get(view="file", file_path=...)` to inspect bounded content before approval. After apply, `asset_get` reads accepted versions. [Accepted-asset retrieval](accepted-assets.md) defines range, digest and EOF handling. Any client-side installation or script execution needs its own authorisation.

The lifecycle rules are implemented in [`internal/control/proposals.go`](../internal/control/proposals.go) and the `internal/service` proposal handlers; operation arguments are defined in [`internal/execute/arguments.json`](../internal/execute/arguments.json). The [contracts](contracts.md#proposal-records-and-lifecycle) define the exposed fields.
