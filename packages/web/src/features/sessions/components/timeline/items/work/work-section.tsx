import {useState, type ReactNode} from "react";
import Icon from "@/components/ui/icon";
import RollingText from "@/components/ui/rolling-text";
import WorkExpansionBody from "@/features/sessions/components/timeline/items/work/work-expansion-body";
import type {useWorkExpansion} from "@/features/sessions/hooks/use-work-expansion";
import {cn} from "@/lib/cn";

interface WorkSectionProps {
  readonly expansion: ReturnType<typeof useWorkExpansion>;
  readonly title: string;
  readonly live?: boolean;
  readonly children: ReactNode;
}

export default function WorkSection(props: WorkSectionProps) {
  const {expansion, title, live = false, children} = props;
  const {expanded, toggle} = expansion;
  const [animate] = useState(live);
  return (
    <section className="flex flex-col">
      <button
        aria-expanded={expanded}
        className={cn(
          "group/header flex h-7 w-full cursor-pointer items-center gap-1.5 text-left text-sm text-ink-muted transition-colors hover:text-ink motion-reduce:animate-none",
          animate && "animate-work-reveal [animation-duration:360ms]"
        )}
        onClick={toggle}
        type="button"
      >
        <span className="grid w-[15px] shrink-0 place-items-center justify-items-start">
          <Icon
            className={cn("transition-transform duration-150 ease-out motion-reduce:transition-none", expanded ? "-translate-x-[3px]" : "-translate-x-[4.5px] -rotate-90")}
            name="chevron-down"
            size="xs"
          />
        </span>
        <RollingText className="[--shimmer-duration:3.4s]" shimmer={live}>
          {title}
        </RollingText>
      </button>
      <WorkExpansionBody expanded={expanded}>{children}</WorkExpansionBody>
    </section>
  );
}
