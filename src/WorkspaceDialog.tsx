import { useEffect, useId, useRef, type ReactNode } from "react";

export function WorkspaceDialog({ title, headingAction, busy = false, wide = false, onDismiss, children }: {
  title: string;
  headingAction?: ReactNode;
  busy?: boolean;
  wide?: boolean;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      className={wide ? "workspace-dialog workspace-dialog-wide" : "workspace-dialog"}
      ref={ref}
      aria-labelledby={headingId}
      onCancel={(event) => { event.preventDefault(); if (!busy) onDismiss(); }}
    >
      <div className="workspace-dialog-heading">
        <h2 id={headingId}>{title}</h2>
        {headingAction}
      </div>
      {children}
    </dialog>
  );
}
