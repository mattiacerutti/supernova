# Documentation

## Who changes what

| Material                                                 | Purpose                                                                               | When to edit                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `docs/` outside `internal/`                              | Help users accomplish the task each document addresses. Keep contributor tooling out. | Correct guidance that becomes inaccurate or incomplete for that task.                                 |
| [AGENTS.md](../../AGENTS.md) and engineering conventions | Project-wide taste and expectations, with area-specific decisions in the owning guide | Only on an explicit request or an agreed change to the standard.                                      |
| Architecture and behavioral guarantees                   | Preserve decisions that must survive a different implementation                       | Update when the maintainer agrees to change the decision. Flag a violation or fix the implementation. |
| Operational procedures                                   | Explain how to perform infrequent, sensitive work                                     | Correct the procedure when the underlying workflow changes.                                           |
| [.agents/skills/](../../.agents/skills/)                 | Guide an agent through a particular task                                              | Only on explicit request or agreement.                                                                |

A local implementation choice sets no precedent on its own. If a review suggests a new convention, raise it with the maintainer and explain which future decision it would change. Finish the task without adding a rule.

## What earns a place

**Preserve the purpose of each document.** Read the destination in full. What did the reader come to do? An index points to resources, a reference answers lookup questions, and a guide teaches a task. A related feature alone does not justify expanding the scope. Propose new documents or a change in scope to the maintainer before writing them.

For internal guidance, start with a decision a capable contributor could reasonably get wrong. What information would change their choice?

- **The code can remove the choice.** Fix the misleading example or improve the API. A caller who keeps combining incompatible options needs a better input type.
- **A check can catch the mistake.** Prefer a type, diagnostic, or behavior test. Prove it catches the violation before retiring the instruction. Preserve safety, recovery, and security guarantees until the protection is verified.
- **Judgment remains.** Explain the competing considerations and the consequence of getting it wrong. For instance, an operation can outlive the connection that requested it. That distinction determines where cancellation belongs even if all the classes change.

## Avoiding drift

Use one home per decision. Keep [AGENTS.md](../../AGENTS.md) as the sole always-loaded project guide. Point to the area guide for specialist judgment. Don't add package-level instruction files.

Ask what would make a passage obsolete. If a routine refactor would invalidate it, let the code describe itself. Keep the lasting guarantee in the guide and explain version-specific workarounds beside the code that needs them. Keep exact details when they are the contract, such as a persisted name or a recovery procedure. Prefer a short illustration of the trade-off over copied source, file inventories, or lists of methods.

When the decision changes, replace the affected passage and fix incoming links. Keep plans, research, and work logs out of the guides. Use short, plain sentences. If the value of an instruction is uncertain, compare how agents handle the same task with and without it.
