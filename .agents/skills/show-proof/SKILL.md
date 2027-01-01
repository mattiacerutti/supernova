---
name: show-proof
description: Demonstrate a Supernova change with a local interactive demo, a before-and-after comparison or a full-app recording for a pull request.
---

# Show proof

When the user asks to see or try a change locally, build a temporary interactive page. For PR evidence or an explicit video request, record the full app instead. A local demo is never the source of a PR recording.

## Local interactive demo

Build the page for this request outside the checkout. Use the actual changed components, including uncommitted edits, with fictional data. No shared demo script or recorder is needed.

- Trace the behavior through the app before deciding what to mount. Include the real parents, providers, styles and layout constraints that affect it. For example, tool rows alone miss the timeline's upward motion. Mount `SessionTimeline` with enough history to scroll, follow the bottom and append live events. If the behavior depends on the whole app, run it in isolation instead of imitating it.
- Give the user controls to exercise the change repeatedly. For comparisons, drive both revisions with the same inputs and timing. Keep demo controls separate from the product UI.
- Try the controls and verify the behavior before sharing. Serve only the temporary demo on `127.0.0.1`. Share the URL, what to try, what is simulated and when the preview expires. Keep it available for feedback, then stop your server and remove the temporary files. Never expose a real workspace or publish the page.

## Full-app video

**Only record the whole product.** Use the production web client connected to its production server. The [E2E harness](../../../packages/web/tests/e2e/harness/) opens an isolated project through the UI. The model is the only fake. Never mount components, inject CSS, edit the DOM or app storage, replay a mock timeline, crop the viewport, or record the user's workspace. If the behavior needs the native shell, stop and say so rather than approximating it in the browser.

### Plan one interaction

Name what a reviewer should notice. Use the same fictional inputs, actions and timing on both sides. For timing changes use `split`; if two 800px-wide windows would change the behavior or hide the difference, use `sequential` at 1280px. For a new flow omit `--before` to record a single full-width walkthrough.

Read the [testing skill](../testing/SKILL.md) and the closest behavior spec. Write one temporary `scenario.ts` **outside Git**, not a new demo page. Use `setup` to reach the starting state, then return the function to film. For example, to show settings opening over a conversation:

```ts
export default {
  async setup({app, model, page, expect}) {
    model.reply("The entry point is main.ts.");
    await app.composer.send("Where does the app start?");
    await expect(app.timeline.text("The entry point is main.ts.")).toBeVisible();
    return async (mark) => {
      mark();
      await page.keyboard.press("ControlOrMeta+Comma");
      await expect(page.getByRole("dialog", {name: "Settings"})).toBeVisible();
    };
  },
};
```

- Optional `projectFiles` and `projectGit` work like `test.use`. `setup` also receives `project`. Use [app](../../../packages/web/tests/e2e/harness/app.ts) and [model](../../../packages/web/tests/e2e/harness/model-server.ts) for staging. Hold a model reply until the reviewer can see the live state.
- Call `mark()` once **immediately before the cause**, not after observing the effect. For example, mark the keystroke or the release of a held response, not the first frame of the animation. Split clips align these marks by padding the start, never speeding up one side or cutting pauses in the middle.
- Assert visible milestones on both revisions. Wait for state, not a timer, for readiness. Allow short reading pauses between steps. Keep the whole clip under 12 seconds and 1.5 MB. Shorten the scenario if needed.

### Capture and review

Run from the repository root with Node 24+, Bun, Playwright Chromium, `ffmpeg` (libx264, drawtext) and `ffprobe` on `PATH`. Use only trusted scenarios and revisions: the recorder builds Git archives, installs locked dependencies, and executes the scenario on your machine. Uncommitted product changes are **not** included. Do not commit just to record without permission.

```sh
node .agents/skills/show-proof/scripts/record.ts /tmp/scenario.ts \
  --before "$(git merge-base HEAD main)" --after HEAD --layout split
```

The recorder prints a fresh temporary directory. Review `preview/clip.mp4` and `preview/poster.png` at full size. Check the first and last frames, alignment, legibility, and that no real paths, names or secrets appear. Compare the raw WebMs if motion looks wrong. If you cannot reproduce the behavior, report that instead of staging a substitute.

Share a local preview for feedback before publishing. If serving it, bind to `127.0.0.1` and serve only `preview/`, never the checkout, test results or server. Keep the scenario for re-recording. Nothing from the clip directory belongs in Git.

## PR artifact (only when requested)

Publish only with the user’s approval. Add a sentence to `preview/report.md` explaining what to watch. Verify the recorded after commit is on the PR. With GitHub's Pull Request Artifacts preview enabled and `github/gh-pr-artifact` installed, publish from `preview/` with an explicit target and commit:

```sh
gh pr-artifact publish "$PR_URL" --name "Visual comparison" --commit "$AFTER_OID" \
  --body-file report.md --attach ./clip.mp4
```

Using the same name updates your artifact. Verify the player in the PR's **Artifacts** tab. Do not substitute a PR comment, body attachment or Actions artifact.
