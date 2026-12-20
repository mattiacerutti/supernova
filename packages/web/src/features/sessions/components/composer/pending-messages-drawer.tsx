import {closestCenter, DndContext, DragOverlay, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent} from "@dnd-kit/core";
import {restrictToParentElement, restrictToVerticalAxis} from "@dnd-kit/modifiers";
import {arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy} from "@dnd-kit/sortable";
import {CSS} from "@dnd-kit/utilities";
import type {PendingMessage} from "@supernova/contracts/services/chat/schemas";
import {useState, type ReactNode} from "react";
import {createPortal} from "react-dom";
import Icon from "@/components/ui/icon";
import IconButton from "@/components/ui/icon-button";
import MessageDrawer from "@/features/sessions/components/composer/message-drawer";
import {cn} from "@/lib/cn";

const grip = <Icon name="grip-vertical" size="xs" className="justify-self-start" />;

interface Actions {
  readonly disabled: boolean;
  readonly edit: (row: PendingMessage) => void;
  readonly remove: (row: PendingMessage) => void;
  readonly reorder: (before: number[], after: number[]) => Promise<void>;
}

interface RowProps {
  readonly row: PendingMessage;
  readonly actions: Actions;
  readonly handle?: ReactNode;
}

function Row(props: RowProps) {
  const {row, actions, handle} = props;

  return (
    <div className="flex h-7 min-w-0 shrink-0 items-center gap-1.5 px-1 text-sm">
      {handle}
      <span className="shrink-0 text-xs text-ink-muted">{row.mode === "steer" ? "Steer" : "Queued"}</span>
      <span className="min-w-0 flex-1 truncate" title={row.preview}>
        {row.preview}
      </span>

      <IconButton label={`Edit ${row.preview}`} size="sm" disabled={actions.disabled} title="Edit" onClick={() => actions.edit(row)}>
        <Icon name="edit" size="xs" />
      </IconButton>
      <IconButton label={`Remove ${row.preview}`} size="sm" disabled={actions.disabled} title="Remove" onClick={() => actions.remove(row)}>
        <Icon name="x" size="xs" />
      </IconButton>
    </div>
  );
}

function SortableRow(props: RowProps) {
  const {row, actions} = props;
  const {attributes, listeners, setNodeRef, isDragging, transition, transform} = useSortable({id: row.id});

  return (
    <div ref={setNodeRef} className={isDragging ? "opacity-0" : undefined} style={{transform: CSS.Translate.toString(transform), transition}}>
      <Row
        row={row}
        actions={actions}
        handle={
          <IconButton
            {...attributes}
            {...listeners}
            label={`Move ${row.preview}`}
            disabled={actions.disabled}
            size="sm"
            className="-ml-1 -mr-3 touch-none cursor-grab active:cursor-grabbing"
          >
            {grip}
          </IconButton>
        }
      />
    </div>
  );
}

interface PendingMessagesDrawerProps {
  readonly messages: readonly PendingMessage[];
  readonly actions: Actions;
  readonly onHeightChange: (height: number) => void;
}

export default function PendingMessagesDrawer(props: PendingMessagesDrawerProps) {
  const {messages, actions, onHeightChange} = props;
  const sensors = useSensors(useSensor(PointerSensor, {activationConstraint: {distance: 5}}), useSensor(KeyboardSensor, {coordinateGetter: sortableKeyboardCoordinates}));
  const [dragging, setDragging] = useState<PendingMessage>();

  const steers = messages.filter((row) => row.mode === "steer");
  const queue = messages.filter((row) => row.mode === "followUp");
  const ids = queue.map((row) => row.id);

  const handleDrop = ({active, over}: DragEndEvent) => {
    setDragging(undefined);
    if (!over || active.id === over.id) return;

    const from = ids.indexOf(Number(active.id));
    const to = ids.indexOf(Number(over.id));
    if (from < 0 || to < 0) return;

    void actions.reorder(ids, arrayMove(ids, from, to));
  };

  return (
    <MessageDrawer kind="pending" count={messages.length} preview={(steers[0] ?? queue[0])?.preview} onHeightChange={onHeightChange}>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        onDragStart={({active}) => setDragging(queue.find((row) => row.id === active.id))}
        onDragCancel={() => setDragging(undefined)}
        onDragEnd={handleDrop}
      >
        <div className={cn("scroll-fade-y flex max-h-48 flex-col-reverse overflow-y-auto", dragging && "cursor-grabbing [&_button]:pointer-events-none")}>
          {steers.map((row) => (
            <Row key={row.id} row={row} actions={actions} />
          ))}

          {queue.length > 1 ? (
            <SortableContext items={ids.toReversed()} strategy={verticalListSortingStrategy} disabled={actions.disabled}>
              <div className="flex shrink-0 flex-col-reverse" role="group" aria-label="Queued messages">
                {queue.map((row) => (
                  <SortableRow key={row.id} row={row} actions={actions} />
                ))}
              </div>
            </SortableContext>
          ) : (
            queue[0] && <Row row={queue[0]} actions={actions} />
          )}
        </div>

        {createPortal(
          <DragOverlay dropAnimation={null}>
            {dragging && (
              <div inert className="bg-surface-recessed">
                <Row row={dragging} actions={actions} handle={<span className="-ml-1 -mr-3 grid size-6 items-center text-ink-muted">{grip}</span>} />
              </div>
            )}
          </DragOverlay>,
          document.body
        )}
      </DndContext>
    </MessageDrawer>
  );
}
