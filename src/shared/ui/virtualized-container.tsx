import React from 'react';
import { List, type RowComponentProps } from 'react-window';

export interface VirtualizedContainerProps<T> {
  readonly items: readonly T[];
  readonly threshold?: number;
  readonly rowHeight?: number;
  readonly height?: number;
  readonly className?: string;
  readonly keyExtractor?: (item: T, index: number) => string | number;
  readonly renderItem: (item: T, index: number) => React.ReactNode;
}

interface ExtraRowProps<T> {
  readonly items: readonly T[];
  readonly renderItem: (item: T, index: number) => React.ReactNode;
}

function VirtualRow<T>({
  index,
  style,
  items,
  renderItem,
}: RowComponentProps<ExtraRowProps<T>>): React.JSX.Element {
  const item = items[index];
  if (!item) {
    return <div style={style} className="overflow-hidden" />;
  }
  return (
    <div style={style} className="overflow-hidden">
      {renderItem(item, index)}
    </div>
  );
}

export function VirtualizedContainer<T>({
  items,
  threshold = 100,
  rowHeight = 36,
  height = 400,
  className = '',
  keyExtractor,
  renderItem,
}: VirtualizedContainerProps<T>): React.JSX.Element {
  const shouldVirtualize = items.length > threshold;

  if (!shouldVirtualize) {
    return (
      <div className={`overflow-y-auto ${className}`} style={{ maxHeight: height }}>
        {items.map((item, index) => {
          const key = keyExtractor ? keyExtractor(item, index) : index;
          return (
            <div key={key} style={{ minHeight: rowHeight }}>
              {renderItem(item, index)}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className={`virtualized-list-host ${className}`}>
      <List<ExtraRowProps<T>>
        rowCount={items.length}
        rowHeight={rowHeight}
        rowComponent={VirtualRow}
        rowProps={{ items, renderItem }}
        style={{ height, width: '100%' }}
      />
    </div>
  );
}
