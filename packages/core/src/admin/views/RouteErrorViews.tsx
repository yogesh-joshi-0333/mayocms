interface Props {
  onNavigate: (path: string) => void;
}

function Screen({ title, text, onNavigate }: Props & { title: string; text: string }) {
  return (
    <div role="alert" className="max-w-md mx-auto py-20 text-center">
      <h1 className="text-xl font-bold text-slate-900 mb-2">{title}</h1>
      <p className="text-sm text-slate-500 mb-6">{text}</p>
      <button
        type="button"
        onClick={() => onNavigate('/admin')}
        className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold"
      >
        Back to the dashboard
      </button>
    </div>
  );
}

export function NotFoundView({ onNavigate }: Props) {
  return <Screen title="Page not found" text="This admin page does not exist or has moved." onNavigate={onNavigate} />;
}

export function AccessDeniedView({ onNavigate }: Props) {
  return <Screen title="Access denied" text="Your role does not allow this page. Ask a site owner if you need it." onNavigate={onNavigate} />;
}
