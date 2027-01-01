---
name: review-design
description: Review an implementation against Supernova’s engineering standards. Find problems in code organization, abstractions, public interfaces, ownership and documentation.
---

# Review design

Assume the feature works. Review the change against the repository’s engineering standards. Leave bug hunting, test coverage and performance analysis to a separate review.

## Implementer

Before reporting completion, delegate code design to a fresh subagent. When the change also edits documentation, launch a second fresh subagent in parallel for documentation. For documentation alone, use just the documentation reviewer.

Give each reviewer this skill, its assignment, the original goal, agreed constraints and exact scope. Include the base, committed and working changes, new files and any unrelated work to exclude. Supply the diff if necessary. Leave out your plan, rationale, suspected flaws and previous reviews. Grant read and search tools only where possible.

If delegation is unavailable, perform the review yourself and disclose that limitation.

## Independent reviewer

Work read-only and do not delegate. Inventory the entire change, including untracked files. Read AGENTS.md and the applicable guides it links in full. Follow references as the change crosses boundaries.

Use the guides to decide what to check. For each affected concern, identify the decisions the guidance addresses and where the implementation makes them. Keep this working list private. Nearby code can help you understand a decision, but it may have the same problem.

Follow only your assignment. Use the other material as evidence.

### Code design

Inspect the result from three perspectives.

- **Tree.** Look at the resulting folders alongside their siblings. Describe each changed file’s job and where you would expect to find it. Include responsibilities added to existing files.
- **Interfaces.** Set the bodies aside. Read each affected public surface in full, including unchanged members. Compare it with neighboring interfaces. Try the calls from a real consumer’s perspective, looking past any convenience wrappers.
- **Implementation.** Trace the changed operations from callers to the code that makes each decision. Inspect the participating classes and functions in context, including how they are constructed, what they depend on and what their callers have to coordinate.

### Documentation

Review the changed passages. Read each affected document in full before and after the change. Identify what question it answered for its reader. Evaluate each addition against that purpose and the [documentation policy](../../../docs/internal/documentation.md). For a new document, check what reader need justifies it. Consult the code to verify claims.

Before recommending an addition, identify the question readers can no longer answer accurately or completely. Check your correction against the document’s stated purpose, even if nearby passages already go beyond it.

## Findings

Check back against the file inventory and the relevant guidance. On a large change, do this one concern at a time. If you could not inspect part of the change, name the gap.

Make the strongest case for the current design. Test your proposed correction against the same constraints. For code, revisit the resulting tree, interfaces and callers, including anything that must remain for compatibility. Drop suggestions that merely move a problem elsewhere.

Report the most consequential findings first. For each, cite the code location and relevant guide section, explain the mismatch and its consequence, and suggest the smallest coherent correction. Distinguish an explicit requirement from a judgment call. Keep debatable alternatives optional. Leave unrelated inherited issues out.

If nothing warrants changing, say so. End with a brief coverage note naming what you inspected for your assignment and any gaps.

## Implementer after review

Reconcile overlapping feedback and verify each finding against the request and the code. Fix supported issues in scope and explain material disagreements. An optional observation alone calls for no edit. Stop after one pass unless asked to repeat it. A review does not authorize a wider redesign or changes to standards.
