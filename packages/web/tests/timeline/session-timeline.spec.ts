import {BOTTOM_TOLERANCE_PX, DETACHED_DISTANCE_PX, expect, test} from "@tests/timeline/fixture";
import type {TimelineDriver, VisibleTextAnchor} from "@tests/timeline/fixture";
import type {TimelineVisualSample} from "@tests/timeline/test-api";
import {OTHER_SESSION_ID, PAGED_SESSION_ID, PAGED_SESSION_PAGE_TURNS, PAGED_SESSION_TITLE, TIMELINE_SESSION_ID, timelineStreamLine} from "@tests/timeline/data";

function visibleSamples(samples: readonly TimelineVisualSample[], sessionId: string): readonly TimelineVisualSample[] {
  return samples.filter((sample) => sample.visible && sample.pathname === `/session/${sessionId}`);
}

function assertBottomLocked(input: {readonly minimumFrameCount?: number; readonly samples: readonly TimelineVisualSample[]; readonly sessionId?: string}): void {
  const {minimumFrameCount = 4, samples, sessionId = TIMELINE_SESSION_ID} = input;
  const visible = visibleSamples(samples, sessionId);
  const frames = visible.filter((sample) => sample.source === "frame");
  const violation = visible.find((sample) => sample.bottomDistance > BOTTOM_TOLERANCE_PX);

  expect(frames.length, "the browser should sample enough rendered frames").toBeGreaterThanOrEqual(minimumFrameCount);
  expect(violation, `bottom lock broke in a ${violation?.source ?? "unknown"} sample: ${JSON.stringify(violation)}`).toBeUndefined();
}

function assertSustainedDetachment(samples: readonly TimelineVisualSample[]): void {
  const frames = visibleSamples(samples, TIMELINE_SESSION_ID).filter((sample) => sample.source === "frame");
  const detachedIndex = frames.findIndex((sample) => sample.bottomDistance >= DETACHED_DISTANCE_PX);
  const detachedFrames = detachedIndex >= 0 ? frames.slice(detachedIndex) : [];
  const reattachedFrame = detachedFrames.find((sample) => sample.bottomDistance <= BOTTOM_TOLERANCE_PX);

  expect(detachedIndex, "at least one rendered frame should show the user's detached position").toBeGreaterThanOrEqual(0);
  expect(detachedFrames.length, "detachment must survive multiple later frames and stream updates").toBeGreaterThanOrEqual(6);
  expect(reattachedFrame, `timeline unexpectedly returned to the bottom: ${JSON.stringify(reattachedFrame)}`).toBeUndefined();
}

function assertAnchorUnmoved(before: VisibleTextAnchor, after: VisibleTextAnchor, samples: readonly TimelineVisualSample[]): void {
  const visible = visibleSamples(samples, TIMELINE_SESSION_ID);
  const scrollJump = visible.find((sample) => Math.abs(sample.scrollTop - before.scrollTop) > 1);

  expect(after.text, "the same transcript message should remain visible").toBe(before.text);
  expect(Math.abs(after.elementTop - before.elementTop), "the visible message should not move during settlement").toBeLessThanOrEqual(1);
  expect(Math.abs(after.scrollTop - before.scrollTop), "native scrollTop should remain stable during settlement").toBeLessThanOrEqual(1);
  expect(scrollJump, `a transient scroll jump was rendered during settlement: ${JSON.stringify(scrollJump)}`).toBeUndefined();
}

/** The sent bubble paints at the end, rising into place: never above where it lands, never jumping down. */
function assertBubbleRises(input: {readonly rowIndexBeforeSend: number; readonly samples: readonly TimelineVisualSample[]}): void {
  const {rowIndexBeforeSend, samples} = input;
  const frames = visibleSamples(samples, TIMELINE_SESSION_ID).filter((sample) => sample.lastRowIndex > rowIndexBeforeSend && sample.lastUserMessageTop !== null);
  expect(frames.length, "the sent message should paint over several frames").toBeGreaterThanOrEqual(4);
  const landed = frames.at(-1)!.lastUserMessageTop!;
  const above = frames.find((sample) => sample.lastUserMessageTop! < landed - 1);
  const downward = frames.find((sample, index) => index > 0 && sample.lastUserMessageTop! > frames[index - 1]!.lastUserMessageTop! + 1);
  expect(above, `the bubble should not travel above where it lands: ${JSON.stringify(above)}`).toBeUndefined();
  expect(downward, `the bubble should only rise: ${JSON.stringify(downward)}`).toBeUndefined();
  expect(
    frames.some((sample) => sample.scrollButtonVisible),
    "hide the scroll-to-latest button while sending"
  ).toBe(false);
}

async function waitForPrimaryFrames(input: {readonly count?: number; readonly timeline: TimelineDriver}): Promise<readonly TimelineVisualSample[]> {
  const {count = 4, timeline} = input;
  await expect
    .poll(async () => timeline.visibleFrameSamples(await timeline.visualSamples()).length, {message: "timeline should render sampled frames"})
    .toBeGreaterThanOrEqual(count);
  return await timeline.visualSamples();
}

async function waitForNavigationFrames(input: {
  readonly beforeScrollHeight: number;
  readonly direction: "grow" | "shrink";
  readonly timeline: TimelineDriver;
}): Promise<readonly TimelineVisualSample[]> {
  const {beforeScrollHeight, direction, timeline} = input;
  await expect
    .poll(async () => {
      const frames = timeline.visibleFrameSamples(await timeline.visualSamples());
      return frames.filter((sample) => (direction === "grow" ? sample.scrollHeight > beforeScrollHeight : sample.scrollHeight < beforeScrollHeight)).length;
    })
    .toBeGreaterThanOrEqual(2);
  return await waitForPrimaryFrames({timeline});
}

test.describe("session timeline visual stability", () => {
  test.beforeEach(async ({timeline}) => {
    await timeline.openMainSession();
  });

  test("opens long uncached sessions at the bottom", async ({timeline}) => {
    await timeline.expectAtBottom();
    const initialSamples = await timeline.visualSamples();
    assertBottomLocked({minimumFrameCount: 1, samples: initialSamples});
    expect(
      initialSamples.find((sample) => sample.pathname === `/session/${TIMELINE_SESSION_ID}` && sample.scrollButtonVisible),
      "the scroll-to-latest button should stay hidden while the initial position settles"
    ).toBeUndefined();

    await timeline.resetVisualProbe();
    await timeline.switchToOtherSession();
    await timeline.expectAtBottom();
    const switchedSamples = await timeline.visualSamples();
    assertBottomLocked({minimumFrameCount: 1, samples: switchedSamples, sessionId: OTHER_SESSION_ID});
    expect(
      switchedSamples.find((sample) => sample.pathname === `/session/${OTHER_SESSION_ID}` && sample.scrollButtonVisible),
      "the scroll-to-latest button should stay hidden while a switched session settles"
    ).toBeUndefined();
  });

  test("keeps following when a new session first grows beyond the viewport", async ({page, timeline}) => {
    const sessionId = await timeline.startEmptySession();
    await timeline.expectStatusOutsideVirtualization();
    expect(await timeline.isScrollable(), "the initial response should still fit inside the viewport").toBe(false);
    // An upward key cannot move a timeline that fits, so it must not detach it either.
    await page.getByLabel("Session timeline").focus();
    await page.keyboard.press("ArrowUp");
    await timeline.resetVisualProbe();

    await timeline.waitForLineGrowth(90);

    expect(await timeline.isScrollable(), "the growing response should overflow the viewport").toBe(true);
    expect(await timeline.isFollowing(), "the first overflow must not detach auto-follow").toBe(true);
    await timeline.expectAtBottom();
    const samples = await timeline.visualSamples();
    const fittingFrames = visibleSamples(samples, sessionId).filter((sample) => sample.scrollHeight <= sample.clientHeight);

    assertBottomLocked({minimumFrameCount: 1, samples, sessionId});
    expect(fittingFrames.length, "the stream should render while the new timeline still fits").toBeGreaterThanOrEqual(2);
    expect(Math.max(...fittingFrames.map((sample) => sample.streamOffset)), "content should not animate before scrolling is possible").toBeLessThanOrEqual(0.5);
  });

  test("the status footer eases down while a new session's response grows into free space", async ({timeline}) => {
    const sessionId = await timeline.startEmptySession();
    await timeline.expectStatusOutsideVirtualization();
    await timeline.waitForLineGrowth(2);
    await timeline.resetVisualProbe();

    await timeline.waitForLineGrowth(12);

    const fittingFrames = visibleSamples(await timeline.visualSamples(), sessionId).filter((sample) => sample.scrollHeight <= sample.clientHeight);
    const easingFrames = fittingFrames.filter((sample) => sample.statusFooterOffset < -0.5);
    expect(fittingFrames.length, "the response should grow inside the viewport for a while").toBeGreaterThanOrEqual(2);
    expect(easingFrames.length, "the footer should be displaced upward and ease into place as rows push it down").toBeGreaterThanOrEqual(2);
    // On the frame layout moves the footer down, the painted footer must not
    // have moved with it: the catch-up transform holds it in place and eases.
    const jumpedFrames = fittingFrames.filter((sample, index) => {
      const previous = fittingFrames[index - 1];
      if (previous === undefined || sample.statusFooterTop === null || previous.statusFooterTop === null) return false;
      const layoutMoved = sample.statusFooterTop - sample.statusFooterOffset > previous.statusFooterTop - previous.statusFooterOffset + 0.5;
      return layoutMoved && sample.statusFooterTop > previous.statusFooterTop + 2;
    });
    expect(jumpedFrames, "the footer should never jump when layout pushes it down; it only eases").toEqual([]);
    expect(Math.max(...fittingFrames.map((sample) => sample.streamOffset)), "rows should not animate while nothing scrolls").toBeLessThanOrEqual(0.5);
  });

  test("sending a message from the bottom auto-scrolls while streaming", async ({timeline}) => {
    await timeline.expectAtBottom();
    await timeline.sendMessage();
    const firstScrollTop = await timeline.scrollTop();

    await timeline.waitForLineGrowth(60);
    await timeline.expectAtBottom();
    const secondScrollTop = await timeline.scrollTop();

    expect(secondScrollTop, "the viewport should advance with the growing response").toBeGreaterThan(firstScrollTop);
  });

  test("sending a message rises it in at the end and follows the response below it", async ({timeline}) => {
    await timeline.expectAtBottom();
    const rowIndexBeforeSend = await timeline.lastRowIndex();
    await timeline.resetVisualProbe();
    const messageText = "Send this message from the composer";
    await timeline.sendMessage(messageText);

    await timeline.expectAtBottom();
    assertBubbleRises({rowIndexBeforeSend, samples: await timeline.visualSamples()});

    await timeline.waitForLineGrowth(30);
    await timeline.expectAtBottom();
    expect(await timeline.messageViewportTop(messageText), "the response should push the sent message up as it follows").toBeLessThan(0);
  });

  test("streamed content stays bottom-locked in the same frame while auto-following", async ({page, timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(30);
    // Pinning owns motion until it finishes; measure auto-follow afterwards.
    await expect.poll(() => page.locator("[data-timeline-virtual-content]").evaluate((element) => element.parentElement!.getAnimations().length)).toBe(0);

    const samples = await timeline.recordStreamGrowth(60);
    const animatedFrames = visibleSamples(samples, TIMELINE_SESSION_ID).filter((sample) => sample.streamOffset > 0.5);
    const footerPositions = animatedFrames.flatMap((sample) => (sample.statusFooterTop === null ? [] : [sample.statusFooterTop]));

    assertBottomLocked({samples});
    expect(animatedFrames.length, "stream growth should animate independently of logical scrolling").toBeGreaterThanOrEqual(2);
    expect(Math.max(...animatedFrames.map((sample) => sample.streamOffset)), "stream animation should remain bounded while catching up").toBeLessThanOrEqual(57);
    expect(footerPositions.length, "the status footer should remain mounted during animation").toBe(animatedFrames.length);
    expect(Math.max(...footerPositions) - Math.min(...footerPositions), "the status footer should stay fixed while stream rows animate").toBeLessThanOrEqual(1);
  });

  test("scrolling slightly up during streaming detaches from auto-scroll", async ({timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(60);
    await timeline.resetVisualProbe();

    await timeline.detachSlightly();
    await timeline.waitForLineGrowth(90);
    const samples = await waitForPrimaryFrames({count: 8, timeline});

    assertSustainedDetachment(samples);
  });

  test("switching away and back while auto-following a stream keeps auto-follow enabled", async ({timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(45);
    await timeline.expectAtBottom();

    await timeline.switchToOtherSession();
    await timeline.waitForLineGrowth(60);
    await timeline.resetVisualProbe();
    await timeline.switchToMainSession();
    await timeline.expectAtBottom();
    assertBottomLocked({minimumFrameCount: 1, samples: await timeline.visualSamples()});

    assertBottomLocked({samples: await timeline.recordStreamGrowth(60)});
  });

  test("switching away and back opens a detached timeline at the bottom", async ({timeline}) => {
    await timeline.detachFar();
    await timeline.expectDetached();

    await timeline.switchToOtherSession();
    await timeline.resetVisualProbe();
    await timeline.switchToMainSession();
    await timeline.expectAtBottom();

    assertBottomLocked({minimumFrameCount: 1, samples: await timeline.visualSamples()});
  });

  test("clicking scroll to bottom while detached during streaming reattaches to auto-scroll", async ({page, timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(60);
    await timeline.detachFar();
    const detachedScrollTop = await timeline.scrollTop();
    await timeline.resetVisualProbe();

    await timeline.clickScrollToBottom();
    await expect(page.getByLabel("Session timeline"), "the keyboard should keep scrolling the timeline").toBeFocused();

    const attachedScrollTop = await timeline.scrollTop();
    const intermediateFrames = visibleSamples(await timeline.visualSamples(), TIMELINE_SESSION_ID).filter(
      (sample) => sample.source === "frame" && sample.scrollTop > detachedScrollTop + 1 && sample.scrollTop < attachedScrollTop - 1
    );
    expect(intermediateFrames, "scroll to latest should move instantly").toHaveLength(0);

    assertBottomLocked({samples: await timeline.recordStreamGrowth(60)});
  });

  test("manual scrolling to the bottom while detached during streaming reattaches to auto-scroll", async ({timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(60);
    await timeline.detachFar();

    await timeline.manuallyScrollToBottom();

    assertBottomLocked({samples: await timeline.recordStreamGrowth(60)});
  });

  test("scrolling down after reattaching during streaming remains attached", async ({timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(60);
    await timeline.detachSlightly();
    await timeline.clickScrollToBottom();

    await timeline.scrollDown(120);

    assertBottomLocked({samples: await timeline.recordStreamGrowth(60)});
  });

  test("scrolling down while detached during streaming stays detached until the bottom is reached", async ({timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(75);
    await timeline.detachFar();
    const beforeScrollTop = await timeline.scrollTop();
    await timeline.resetVisualProbe();

    await timeline.scrollDown(90);
    await timeline.expectDetached();
    await expect.poll(() => timeline.scrollTop(), {message: "the downward wheel gesture should move the detached viewport"}).toBeGreaterThan(beforeScrollTop);
    await timeline.waitForLineGrowth(90);
    assertSustainedDetachment(await waitForPrimaryFrames({count: 8, timeline}));

    await timeline.manuallyScrollToBottom();
    assertBottomLocked({samples: await timeline.recordStreamGrowth(60)});
  });

  test("sending a message from a detached scroll position keeps the same content visible without scrolling", async ({page, timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(90);
    await timeline.completeMessage();
    await timeline.detachFar();
    const before = await timeline.captureVisibleTextAnchor();
    await timeline.resetVisualProbe();

    await timeline.sendMessage("Sent while reading earlier output", {awaitBottom: false});
    await timeline.waitForLineGrowth(30);
    const samples = await waitForPrimaryFrames({timeline});
    const after = await timeline.measureVisibleTextAnchor(before);

    assertAnchorUnmoved(before, after, samples);
    await expect(page.getByRole("button", {name: "Scroll to latest message"})).toBeVisible();
    await timeline.clickScrollToBottom();
    assertBottomLocked({samples: await timeline.recordStreamGrowth(30)});
  });

  test("the composer and drawer changing while detached keep the same content visible, after turns sent since opening", async ({page, timeline}) => {
    // Each turn sent since the session opened adds rows that a resize of the space around the timeline must still know about.
    for (let turn = 0; turn < 4; turn += 1) {
      await timeline.sendMessage(`Sent since opening ${turn}`);
      await timeline.waitForLineGrowth(12);
      await timeline.completeMessage();
      await timeline.waitForScrollToSettle();
    }
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(20);
    // Into the turns sent since opening, which the stale resize lost track of.
    await page.getByLabel("Session timeline").hover();
    await page.mouse.wheel(0, -300);
    await timeline.waitForScrollToSettle();
    // The replies repeat the same mock lines; each prompt is unique, so the prompts on screen say where the reader is.
    const prompts = () =>
      page.getByLabel("Session timeline").evaluate((viewport) => {
        const box = viewport.getBoundingClientRect();
        return Object.fromEntries(
          [...viewport.querySelectorAll<HTMLElement>("article.justify-end")]
            .map((prompt) => [prompt.textContent ?? "", prompt.getBoundingClientRect()] as const)
            .filter(([, rect]) => rect.bottom > box.top && rect.top < box.bottom)
            .map(([text, rect]) => [text, rect.top])
        );
      });
    const before = await prompts();
    expect(Object.keys(before).length, "a prompt should be on screen to read from").toBeGreaterThan(0);
    const expectInPlace = async (change: string) => {
      const after = await prompts();
      for (const [text, top] of Object.entries(before)) expect(after[text], `"${text}" should stay where it was when ${change}`).toBeCloseTo(top, 0);
    };

    await page.locator('[contenteditable="true"]').first().click();
    await page.keyboard.type("First line");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Second line");
    await timeline.waitForScrollToSettle();
    await expectInPlace("the composer grows");

    // Not tied to undo: a queued or steered message shows the drawer while the conversation stays the same.
    await timeline.showDrawer(true);
    await expectInPlace("the drawer appears");
    await timeline.waitForLineGrowth(10);
    await expectInPlace("the response streams under the drawer");
    await timeline.showDrawer(false);
    await expectInPlace("the drawer leaves");
    await timeline.expectDetached();
  });

  test("scrolling over a long script's calls scrolls the conversation", async ({page, timeline}) => {
    await timeline.sendMessage();
    await page.evaluate(() => window.__supernovaTimelineMock!.scriptReads(Array.from({length: 24}, (_, i) => `file-${i}.ts`)));
    await expect(page.getByRole("button", {name: /^Running script/})).toHaveAttribute("aria-expanded", "true");
    const first = page.getByRole("button", {name: /^Reading\s*file-0\.ts/});
    await first.hover();
    await timeline.waitForScrollToSettle();
    const before = await timeline.scrollTop();
    await page.mouse.wheel(0, 160);
    await expect.poll(() => timeline.scrollTop()).toBeGreaterThan(before);
  });

  test("new calls do not reopen a manually collapsed script", async ({page, timeline}) => {
    await timeline.sendMessage();
    await page.evaluate(() => window.__supernovaTimelineMock!.scriptReads(["first.ts"]));
    const script = page.getByRole("button", {name: /^Running script/});
    await expect(script).toHaveAttribute("aria-expanded", "true");
    await script.click();
    await page.evaluate(() => window.__supernovaTimelineMock!.scriptReads(["first.ts", "second.ts"]));
    await expect(script).toContainText("2 calls");
    await expect(script).toHaveAttribute("aria-expanded", "false");
  });

  test("a shared reply animates open and closed without moving its toggle", async ({page, timeline}) => {
    await timeline.switchToOtherSession();
    const toggle = page.getByRole("button", {name: "3 messages", exact: true});
    const first = page.getByText("Keep the old URLs", {exact: true});
    const top = await toggle.evaluate((button) => button.getBoundingClientRect().top);

    for (const expanded of [true, false]) {
      await timeline.resetVisualProbe();
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", String(expanded));
      await expect(first).toHaveCount(expanded ? 1 : 0);
      await timeline.waitForScrollToSettle();

      const frames = visibleSamples(await timeline.visualSamples(), OTHER_SESSION_ID);
      expect(new Set(frames.map((frame) => frame.scrollHeight)).size).toBeGreaterThan(2);
      expect(await toggle.evaluate((button) => button.getBoundingClientRect().top)).toBeCloseTo(top, 0);
    }
  });

  test("script calls reveal once and expanding source holds the reading position", async ({page, timeline}) => {
    await timeline.sendMessage();
    await page.evaluate(() => window.__supernovaTimelineMock!.scriptReads(["first.ts"]));
    const first = page.getByRole("button", {name: /^Reading\s*first.ts/});
    await expect(first).toBeVisible();
    await timeline.waitForScrollToSettle();
    await page.evaluate(() => window.__supernovaTimelineMock!.scriptReads(["first.ts", "second.ts"]));
    const second = page.getByRole("button", {name: /^Reading\s*second.ts/});
    await expect(second).toBeVisible();
    const animation = (button: HTMLElement | SVGElement) => getComputedStyle(button.parentElement!).animationName;
    expect(await second.evaluate(animation)).toBe("work-reveal");
    expect(await first.evaluate(animation)).toBe("none");
    // Automatic expansion leaves the viewport following the end, unlike a manual toggle.
    await timeline.expectAtBottom();
    // scrollTop reaches the end before the canvas finishes easing into place.
    await expect.poll(() => page.locator("[data-timeline-virtual-content]").evaluate((canvas) => canvas.getAnimations().length)).toBe(0);
    const source = page.getByRole("button", {name: "JavaScript", exact: true});
    const top = await source.evaluate((element) => element.getBoundingClientRect().top);
    await timeline.resetVisualProbe();
    await source.click();
    await expect(page.locator("pre.shiki")).toBeVisible();
    await timeline.waitForScrollToSettle();
    expect(await source.evaluate((element) => element.getBoundingClientRect().top)).toBeCloseTo(top, 0);
    const frames = await timeline.visualSamples();
    expect(new Set(frames.map((frame) => frame.scrollHeight)).size).toBeGreaterThan(2);
    expect(new Set(frames.map((frame) => frame.scrollTop)).size).toBe(1);
  });

  test("/undo from the bottom removes the latest message and stays at the bottom in the same frame", async ({timeline}) => {
    await timeline.expectAtBottom();
    const beforeScrollHeight = await timeline.scrollHeight();
    await timeline.resetVisualProbe();

    await timeline.undoLatestWithSlashCommand();
    const samples = await waitForNavigationFrames({beforeScrollHeight, direction: "shrink", timeline});

    assertBottomLocked({samples});
  });

  test("/undo of a turn just sent stays at the bottom with the previous turn", async ({timeline}) => {
    await timeline.sendMessage("A message that will be undone");
    await timeline.waitForLineGrowth(5);
    await timeline.abortMessage();
    const beforeScrollHeight = await timeline.scrollHeight();

    await timeline.undoLatestWithSlashCommand();

    expect(await timeline.scrollHeight(), "the reverted turn should leave no space behind").toBeLessThan(beforeScrollHeight);
    await timeline.expectAtBottom();
  });

  test("/undo from a detached position removes the latest message without moving visible content", async ({timeline}) => {
    await timeline.detachFar();
    const before = await timeline.captureVisibleTextAnchor();
    const beforeScrollHeight = await timeline.scrollHeight();
    await timeline.resetVisualProbe();

    await timeline.undoLatestWithSlashCommand();
    const samples = await waitForNavigationFrames({beforeScrollHeight, direction: "shrink", timeline});
    const after = await timeline.measureVisibleTextAnchor(before);

    assertAnchorUnmoved(before, after, samples);
  });

  test("manual revert from the bottom removes the latest message and stays at the bottom", async ({timeline}) => {
    await timeline.expectAtBottom();
    const beforeScrollHeight = await timeline.scrollHeight();
    await timeline.resetVisualProbe();

    await timeline.revertLatestMessage();
    const samples = await waitForNavigationFrames({beforeScrollHeight, direction: "shrink", timeline});

    assertBottomLocked({samples});
  });

  test("manual revert to a message scrolled up to ends at the bottom, above the drawer", async ({page, timeline}) => {
    const viewport = page.getByLabel("Session timeline");
    await viewport.hover();
    await page.mouse.wheel(0, -1400);
    await timeline.waitForScrollToSettle();
    const prompts = viewport.locator("[data-index]", {has: page.locator("article.justify-end")});
    const middle = await viewport.evaluate((element) => element.getBoundingClientRect().top + element.clientHeight / 2);
    const tops = await prompts.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().top));
    const nearest = prompts.nth(tops.reduce((best, top, index) => (Math.abs(top - middle) < Math.abs(tops[best]! - middle) ? index : best), 0));

    await nearest.hover();
    await nearest.getByRole("button", {name: "Revert to this message"}).click();
    await expect(page.getByRole("button", {name: "Expand rolled back messages"})).toBeVisible();
    await timeline.waitForScrollToSettle();

    // Everything below the reader is gone and the drawer grows after the revert lands: the end above it is the place.
    await expect.poll(() => timeline.bottomDistance(), {message: "the timeline should end above the drawer, not behind it"}).toBeLessThanOrEqual(BOTTOM_TOLERANCE_PX);
    await page.waitForTimeout(400);
    expect(await timeline.bottomDistance(), "the end should stay in view once the drawer has grown").toBeLessThanOrEqual(BOTTOM_TOLERANCE_PX);
  });

  test("/redo from the bottom restores the latest message and stays at the bottom in the same frame", async ({timeline}) => {
    await timeline.undoLatestWithSlashCommand();
    await timeline.expectAtBottom();
    const beforeScrollHeight = await timeline.scrollHeight();
    await timeline.resetVisualProbe();

    await timeline.redoLatestWithSlashCommand();
    const samples = await waitForNavigationFrames({beforeScrollHeight, direction: "grow", timeline});

    assertBottomLocked({samples});
  });

  test("manual restore from a detached position restores the latest message without moving visible content", async ({timeline}) => {
    await timeline.undoLatestWithSlashCommand();
    await timeline.detachFar();
    await timeline.expandRolledBackMessages();
    const before = await timeline.captureVisibleTextAnchor();
    const beforeScrollHeight = await timeline.scrollHeight();
    await timeline.resetVisualProbe();

    await timeline.restoreLatestMessage();
    const samples = await waitForNavigationFrames({beforeScrollHeight, direction: "grow", timeline});
    const after = await timeline.measureVisibleTextAnchor(before);

    assertAnchorUnmoved(before, after, samples);
  });

  test("message completes while following and stays at the bottom", async ({timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(60);
    await timeline.expectAtBottom();
    await timeline.resetVisualProbe();

    await timeline.completeMessage();
    await timeline.expectAtBottom();

    assertBottomLocked({samples: await waitForPrimaryFrames({timeline})});
  });

  test("a multi-step response completes while following and stays at the bottom in the same frame", async ({timeline}) => {
    await timeline.sendMessage();
    await timeline.breakForReasoning();
    await timeline.waitForLineGrowth(12);
    await timeline.breakForReasoning();
    await timeline.waitForLineGrowth(8);
    await expect.poll(() => timeline.streamedResponseCount(), {message: "the response should be split into two assistant messages"}).toBe(2);
    await timeline.detachSlightly();
    await timeline.manuallyScrollToBottom();
    await timeline.resetVisualProbe();

    await timeline.completeMessage();
    await timeline.expectAtBottom();

    assertBottomLocked({samples: await waitForPrimaryFrames({timeline})});
  });

  test("message aborts while following and stays at the bottom", async ({timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(60);
    await timeline.expectAtBottom();
    await timeline.resetVisualProbe();

    await timeline.abortMessage();
    await timeline.expectAtBottom();

    assertBottomLocked({samples: await waitForPrimaryFrames({timeline})});
  });

  test("message completes while detached and keeps the same content visible without scrolling", async ({timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(90);
    await timeline.detachFar();
    const before = await timeline.captureVisibleTextAnchor();
    await timeline.resetVisualProbe();

    await timeline.completeMessage();
    const samples = await waitForPrimaryFrames({timeline});
    const after = await timeline.measureVisibleTextAnchor(before);

    assertAnchorUnmoved(before, after, samples);
  });

  test("message aborts while detached and keeps the same content visible without scrolling", async ({timeline}) => {
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(90);
    await timeline.detachFar();
    const before = await timeline.captureVisibleTextAnchor();
    await timeline.resetVisualProbe();

    await timeline.abortMessage();
    const samples = await waitForPrimaryFrames({timeline});
    const after = await timeline.measureVisibleTextAnchor(before);

    assertAnchorUnmoved(before, after, samples);
  });
});

/** Asserts the tracked message painted at its first top on every frame, never shifted and never unrendered. */
async function expectTrackedTextHeld(timeline: TimelineDriver): Promise<void> {
  await timeline.waitForTrackedFrames();
  const tops = await timeline.trackedMessageTops();
  const first = tops[0];
  expect(first, "the tracked message should be rendered when tracking starts").not.toBeNull();
  const moved = tops.findIndex((top) => top === null || Math.abs(top - first!) > 1);
  expect(moved, `the message moved from ${first} to ${tops[moved]} in frame ${moved} of ${JSON.stringify(tops)}`).toBe(-1);
}

test.describe("reading position across a change of rows", () => {
  // A multi-step turn folds its first message and reasoning behind "Worked for" when it settles.
  for (const {finalLines, firstLines, name, scrollUp, tracked} of [
    {name: "the message after folded work, near the end", firstLines: 30, finalLines: 80, scrollUp: 600, tracked: timelineStreamLine(31)},
    {name: "the message after folded work, more of the fold above than content below", firstLines: 40, finalLines: 20, scrollUp: 400, tracked: timelineStreamLine(41)},
    {name: "the turn before a settling multi-step turn", firstLines: 40, finalLines: 6, scrollUp: 1_300, tracked: "Assistant history 27."},
  ]) {
    test(`settlement keeps ${name} where it was`, async ({timeline}) => {
      await timeline.openMainSession();
      await timeline.sendMessage();
      await timeline.waitForLineGrowth(firstLines);
      await timeline.breakForReasoning();
      await timeline.waitForLineGrowth(finalLines);
      await timeline.detachSlightly();
      await timeline.scrollUp(scrollUp);
      await timeline.waitForScrollToSettle();
      await timeline.trackMessage(tracked);

      await timeline.completeMessage();

      await expectTrackedTextHeld(timeline);
    });
  }

  test("settlement that folds away everything on screen lands on Worked for", async ({page, timeline}) => {
    await timeline.openMainSession();
    await timeline.sendMessage();
    // Three messages, each after a reasoning step: lines 1-20, 21-50 and 51-90.
    await timeline.waitForLineGrowth(20);
    await timeline.breakForReasoning();
    await timeline.waitForLineGrowth(30);
    await timeline.breakForReasoning();
    await timeline.waitForLineGrowth(40);
    await timeline.detachSlightly();
    // Into the second message, which settlement folds along with the first; the final answer starts below the screen.
    await timeline.scrollToText(timelineStreamLine(25));
    const finalAnswerTop = await page.getByLabel("Session timeline").evaluate((viewport) => {
      const final = [...viewport.querySelectorAll<HTMLElement>(".session-markdown")].find((element) => element.textContent?.includes("line 000051"));
      return (final?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY) - viewport.getBoundingClientRect().bottom;
    });
    expect(finalAnswerTop, "the final answer should start below the screen").toBeGreaterThan(0);

    await timeline.completeMessage();

    const workedFor = page
      .getByLabel("Session timeline")
      .getByRole("button", {name: /^Worked for/})
      .last();
    await expect(workedFor).toBeInViewport();
    const top = await workedFor.evaluate((element) => element.getBoundingClientRect().top - element.closest('[aria-label="Session timeline"]')!.getBoundingClientRect().top);
    expect(top, "Worked for should take the folded messages' place at the top of the viewport").toBeLessThan(80);
  });

  test("jumping into rows never measured keeps the place while the response streams", async ({page, timeline}) => {
    await timeline.openMainSession();
    await timeline.sendMessage();
    await timeline.waitForLineGrowth(4);
    // A press on the scrollbar track: the viewport itself takes the pointer, then the position jumps.
    await page.getByLabel("Session timeline").evaluate((viewport) => {
      viewport.dispatchEvent(new PointerEvent("pointerdown", {bubbles: true}));
      viewport.scrollTop = Math.round((viewport.scrollHeight - viewport.clientHeight) / 2);
      viewport.dispatchEvent(new PointerEvent("pointerup", {bubbles: true}));
    });
    await timeline.waitForScrollToSettle();
    await timeline.expectDetached();
    // Rows above the jump settle their estimates as they measure; the reader's place moves with them, not to the end.
    await timeline.trackMessage((await timeline.captureVisibleTextAnchor()).text);

    await page.evaluate(() => window.__supernovaTimelineMock!.emitLines(30));

    await expectTrackedTextHeld(timeline);
  });

  test("loading earlier history keeps the message being read where it was", async ({page, timeline}) => {
    await page.goto(`/session/${PAGED_SESSION_ID}`, {waitUntil: "commit"});
    await expect(page.getByRole("heading", {name: PAGED_SESSION_TITLE})).toBeVisible();
    await timeline.expectAtBottom();
    // Near the top of the first page, so the client asks for the one before it.
    await timeline.scrollUp((await timeline.scrollHeight()) - 900);
    await timeline.waitForScrollToSettle();
    const firstPageHeight = await timeline.scrollHeight();
    await timeline.trackMessage(`Assistant history ${24 - PAGED_SESSION_PAGE_TURNS}.`);

    await timeline.releaseHistoryPage();
    await expect.poll(() => timeline.scrollHeight()).toBeGreaterThan(firstPageHeight);

    await expectTrackedTextHeld(timeline);
  });
});

test.describe("sending", () => {
  test("reduced motion sends without an entrance animation", async ({page, timeline}) => {
    await page.emulateMedia({reducedMotion: "reduce"});
    await timeline.openMainSession();
    const rowIndexBeforeSend = await timeline.lastRowIndex();
    await timeline.resetVisualProbe();
    await timeline.sendMessage("Send without motion");
    const frames = visibleSamples(await timeline.visualSamples(), TIMELINE_SESSION_ID).filter(
      (sample) => sample.lastRowIndex > rowIndexBeforeSend && sample.lastUserMessageTop !== null
    );
    expect(frames.length).toBeGreaterThan(0);
    const landed = frames.at(-1)!.lastUserMessageTop!;
    expect(frames.every((sample) => Math.abs(sample.lastUserMessageTop! - landed) <= 1 && Math.abs(sample.streamOffset) <= 0.5)).toBe(true);
  });
});

test.describe("starting a session", () => {
  test.beforeEach(async ({timeline}) => {
    await timeline.openNewSessionScreen();
  });

  test("keeps the composer and docks it while the first message becomes the new session", async ({page, timeline}) => {
    await timeline.markComposer();
    const heroTop = await timeline.composerTop();

    await timeline.submitComposer("Build the thing");
    await expect(page).toHaveURL(/\/session\/(?!new)[^/?]+$/);
    await expect(page.getByText("Build the thing")).toBeVisible();

    await expect.poll(() => timeline.composerTop(), {message: "the composer should settle at the bottom"}).toBeGreaterThan(heroTop + 100);
    expect(await timeline.composerIsMarked(), "the composer should be the same element, not a remounted copy").toBe(true);
    await expect(page.locator('[contenteditable="true"]').first(), "focus should stay in the composer through the handoff").toBeFocused();
  });
});
