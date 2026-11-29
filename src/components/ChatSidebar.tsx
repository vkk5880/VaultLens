import type { NormalRecord } from '../core/storage/schema';

export interface ChatSidebarProps {
  records: readonly NormalRecord[];
  selected: string | null;
  onSelect: (id: string) => void;
  now?: Date | number | undefined;
  className?: string | undefined;
}

type DateBucket = 'Today' | 'Previous 7 Days' | 'Older';

const BUCKET_ORDER: readonly DateBucket[] = ['Today', 'Previous 7 Days', 'Older'];
const MS_PER_DAY = 86_400_000;

function getDateBucket(updatedAt: string, todayStartMs: number, weekStartMs: number): DateBucket {
  const timestamp = Date.parse(updatedAt);
  if (!Number.isFinite(timestamp)) return 'Older';
  if (timestamp >= todayStartMs) return 'Today';
  if (timestamp >= weekStartMs) return 'Previous 7 Days';
  return 'Older';
}

export function ChatSidebar({
  records,
  selected,
  onSelect,
  now,
  className,
}: ChatSidebarProps) {
  const referenceDate = now instanceof Date ? now : new Date(now ?? Date.now());
  const todayStartMs = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
  ).getTime();
  const weekStartMs = todayStartMs - 7 * MS_PER_DAY;

  const chats = records
    .filter(
      record =>
        record.metadata.kind === 'chat' &&
        record.metadata.policy.storage === 'NORMAL' &&
        record.metadata.state !== 'deleted',
    )
    .slice()
    .sort((a, b) => {
      const timeDiff = Date.parse(b.metadata.updatedAt) - Date.parse(a.metadata.updatedAt);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
      return a.metadata.id.localeCompare(b.metadata.id);
    });

  const grouped: Record<DateBucket, NormalRecord[]> = {
    Today: [],
    'Previous 7 Days': [],
    Older: [],
  };

  for (const record of chats) {
    const bucket = getDateBucket(record.metadata.updatedAt, todayStartMs, weekStartMs);
    grouped[bucket].push(record);
  }

  return (
    <nav
      aria-label="Chat history"
      className={className ? `vl-chat-history ${className}` : 'vl-chat-history'}
    >
      {chats.length === 0 ? (
        <p className="vl-chat-history__empty">No saved chats.</p>
      ) : (
        BUCKET_ORDER.map(bucket => {
          const items = grouped[bucket];
          if (items.length === 0) return null;
          return (
            <section
              key={bucket}
              className="vl-chat-history__group"
              data-chat-group={bucket}
            >
              <h3 className="vl-chat-history__heading vl-text-meta">{bucket}</h3>
              <ul className="vl-chat-history__list">
                {items.map(record => {
                  const title = record.payload.title || 'Untitled chat';
                  const isSelected = selected === record.metadata.id;
                  return (
                    <li key={record.metadata.id}>
                      <button
                        type="button"
                        className={
                          isSelected
                            ? 'vl-chat-history__item vl-text-nav vl-selected'
                            : 'vl-chat-history__item vl-text-nav'
                        }
                        aria-current={isSelected ? 'true' : undefined}
                        title={title}
                        onClick={() => onSelect(record.metadata.id)}
                      >
                        <span className="vl-chat-history__label">{title}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })
      )}
    </nav>
  );
}
