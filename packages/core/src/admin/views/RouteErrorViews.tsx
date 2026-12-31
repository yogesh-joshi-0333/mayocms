interface Props {
  onNavigate: (path: string) => void;
}

function Screen({ title, text, onNavigate }: Props & { title: string; text: string }) {
  return (
    <div role="alert" className="max-w-md mx-auto py-16">
      {/* On a solid card, so the words stay readable on every admin background (U23). */}
      <div className="rounded-3xl glass p-8 text-center">
        <h1 className="text-xl font-bold text-slate-50 mb-2">{title}</h1>
        <p className="text-sm text-slate-200 mb-6">{text}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('/admin')}
            className="px-4 py-2 rounded-lg bg-slate-100 text-slate-900 text-sm font-semibold"
          >
            Back to the dashboard
          </button>
          <button
            type="button"
            onClick={() => window.history.back()}
            className="px-4 py-2 rounded-lg border border-slate-500 text-slate-100 text-sm font-semibold"
          >
            Go back
          </button>
        </div>
      </div>
    </div>
  );
}

export function NotFoundView({ onNavigate }: Props) {
  return <Screen title="Page not found" text="This admin page does not exist or has moved. Check the address, or use Search at the top to find the screen you need." onNavigate={onNavigate} />;
}

export function AccessDeniedView({ onNavigate }: Props) {
  return <Screen title="Access denied" text="Your role does not allow this page. Ask a site owner if you need it." onNavigate={onNavigate} />;
}
