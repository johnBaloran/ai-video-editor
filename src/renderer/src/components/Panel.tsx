import type { CSSProperties, ReactElement, ReactNode } from 'react';

interface PanelProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly className?: string;
  readonly style?: CSSProperties;
}

export function Panel({ title, children, className = '', style }: PanelProps): ReactElement {
  return (
    <section
      aria-label={title}
      style={style}
      className={`flex min-h-0 min-w-0 flex-col overflow-hidden bg-neutral-900 ${className}`}
    >
      <header className="flex h-8 shrink-0 items-center border-b border-neutral-800 px-3 text-xs font-semibold tracking-wide text-neutral-400 uppercase">
        {title}
      </header>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </section>
  );
}

/** Honest placeholder for panels whose features arrive in a later phase. */
export function EmptyState({
  title,
  detail,
}: {
  readonly title: string;
  readonly detail: string;
}): ReactElement {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 p-4 text-center">
      <p className="text-sm text-neutral-400">{title}</p>
      <p className="text-xs text-neutral-600">{detail}</p>
    </div>
  );
}
