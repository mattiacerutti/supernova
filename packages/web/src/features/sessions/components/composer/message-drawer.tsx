import {AnimatePresence, motion} from "framer-motion";
import {useLayoutEffect, useRef, useState} from "react";
import {flushSync} from "react-dom";
import type {ReactNode} from "react";
import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";

const DRAWER_TRANSITION = {duration: 0.2, ease: "easeOut"} as const;

interface MessageDrawerProps {
  readonly count: number;
  readonly kind: "rolled back" | "pending";
  readonly preview: ReactNode;
  readonly children: ReactNode;
  readonly onHeightChange?: (height: number) => void;
}

export default function MessageDrawer(props: MessageDrawerProps) {
  const {count, kind, preview, children, onHeightChange} = props;
  const [expanded, setExpanded] = useState(false);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const visible = count > 0;

  useLayoutEffect(() => {
    if (!onHeightChange) return;

    const drawer = drawerRef.current;
    if (!drawer) {
      onHeightChange(0);
      return;
    }

    const updateHeight = (): void => {
      // Without the 20px tucked under the composer, and without the expanded list, which covers the timeline instead of moving it.
      const listHeight = listRef.current?.getBoundingClientRect().height ?? 0;
      onHeightChange(Math.max(0, drawer.getBoundingClientRect().height - listHeight - 20));
    };

    updateHeight();

    // Synchronously, so the timeline makes room in the frame the drawer grew instead of trailing it by one.
    const observer = new ResizeObserver(() => flushSync(updateHeight));
    observer.observe(drawer);
    if (listRef.current) observer.observe(listRef.current);

    return () => observer.disconnect();
  }, [expanded, onHeightChange, visible]);

  const handleToggle = (): void => {
    setExpanded((current) => !current);
  };

  const handleExitComplete = (): void => {
    setExpanded(false);
    onHeightChange?.(0);
  };

  return (
    <AnimatePresence initial={false} onExitComplete={handleExitComplete}>
      {visible && (
        <motion.div
          animate={{height: "auto", opacity: 1, y: 0}}
          className="-mb-5 overflow-hidden"
          exit={{height: 0, opacity: 0, y: 8}}
          initial={{height: 0, opacity: 0, y: 8}}
          ref={drawerRef}
          transition={DRAWER_TRANSITION}
        >
          <div className="min-h-0 min-w-0 overflow-hidden">
            <div className="relative mx-2 overflow-hidden rounded-t-3xl corner-superellipse/1.3 bg-surface-recessed px-4 pb-7 pt-2.5 inset-ring-1 inset-ring-border-muted">
              <div className="flex items-center justify-between gap-3 px-1">
                <div className="flex min-w-0 items-center gap-2 text-sm text-ink">
                  <span className="shrink-0 font-medium">
                    {count} {kind} {count === 1 ? "message" : "messages"}
                  </span>
                  {!expanded && preview && <span className="min-w-0 truncate text-ink-muted">{preview}</span>}
                </div>

                <Button
                  aria-expanded={expanded}
                  aria-label={`${expanded ? "Collapse" : "Expand"} ${kind} messages`}
                  className="w-auto shrink-0"
                  onClick={handleToggle}
                  shape="icon"
                  size="sm"
                  variant="ghost"
                >
                  <motion.span animate={{rotate: expanded ? 180 : 0}} className="inline-grid" transition={DRAWER_TRANSITION}>
                    <Icon name="chevron-down" size="xs" />
                  </motion.span>
                </Button>
              </div>

              <AnimatePresence initial={false}>
                {expanded && (
                  <motion.div animate={{height: "auto", opacity: 1}} exit={{height: 0, opacity: 0}} initial={{height: 0, opacity: 0}} ref={listRef} transition={DRAWER_TRANSITION}>
                    <div className="min-h-0 min-w-0 overflow-visible pt-3">{children}</div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
