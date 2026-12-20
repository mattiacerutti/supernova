import {AnimatePresence, motion, useReducedMotion} from "framer-motion";
import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";
import UserMessage from "@/features/sessions/components/timeline/items/user/user-message";
import {useWorkExpansion} from "@/features/sessions/hooks/use-work-expansion";
import type {UserSessionTimelineItem} from "@/features/sessions/types/session-timeline-item";
import {cn} from "@/lib/cn";

interface MessageStackProps {
  readonly item: UserSessionTimelineItem;
  readonly onRevertToMessage?: (id: string) => void;
}

export default function MessageStack(props: MessageStackProps) {
  const {item, onRevertToMessage} = props;
  const {expanded, toggle} = useWorkExpansion(`messages:${item.message.id}`);
  const reducedMotion = useReducedMotion();

  const steered = item.type === "steer";
  const revert = steered ? undefined : onRevertToMessage;
  const earlier = item.earlier;
  if (!earlier?.length) return <UserMessage message={item.message} steered={steered} onRevertToMessage={revert} />;

  return (
    <div className="flex min-w-0 flex-col">
      <Button variant="ghost" className="mb-1.5 flex items-center gap-1 self-end px-1 py-1 text-xs font-medium" aria-expanded={expanded} onClick={toggle}>
        {steered && <Icon name="corner-left-up" size="xs" />}
        {steered ? "Steered · " : ""}
        {earlier.length + 1} messages
        <Icon name="chevron-down" size="xs" className={cn("motion-safe:transition-transform", expanded && "rotate-180")} />
      </Button>

      <div inert={!expanded}>
        <AnimatePresence initial={false}>
          {expanded && (
            <motion.div
              className="overflow-clip"
              initial={{height: 0, opacity: 0}}
              animate={{height: "auto", opacity: 1}}
              exit={{height: 0, opacity: 0}}
              transition={{duration: reducedMotion ? 0 : 0.2, ease: "easeOut"}}
            >
              <div className="space-y-1 pb-1">
                {earlier.map((message) => (
                  <UserMessage key={message.id} message={message} stackDepth={0} onRevertToMessage={revert} />
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <UserMessage message={item.message} stackDepth={expanded ? 0 : earlier.length} onRevertToMessage={revert} />
    </div>
  );
}
