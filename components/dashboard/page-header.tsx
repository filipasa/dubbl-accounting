interface PageHeaderProps {
  title: string;
  description?: string;
  children?: React.ReactNode;
}

export function PageHeader({ title, description, children }: PageHeaderProps) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
        <div className="space-y-1 min-w-[200px]">
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight whitespace-nowrap">
            {title}
          </h1>
          {description && (
            <p className="text-sm text-muted-foreground">{description}</p>
          )}
        </div>
        {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
      </div>
      <div className="h-px bg-gradient-to-r from-emerald-500/20 via-border to-transparent" />
    </div>
  );
}
