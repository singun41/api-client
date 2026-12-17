import { forwardRef, type ButtonHTMLAttributes } from "react";

const icons = {
  plus: <path d="M12 5v14M5 12h14" />,
  save: (
    <>
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
      <path d="M17 21v-8H7v8M7 3v5h8" />
    </>
  ),
  moon: <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4.5" />
      <path d="M12 1.5v2M12 20.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M1.5 12h2M20.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4" />
    </>
  ),
};

export type IconName = keyof typeof icons;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {icons[name]}
    </svg>
  );
}

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> & {
  icon: IconName;
  /** 스크린 리더와 툴팁에 쓰는 버튼 이름입니다. */
  label: string;
  /** 툴팁을 이름과 다르게 보여 줄 때 씁니다. */
  tooltip?: string;
};

/** 문구 없이 아이콘만 보이는 버튼입니다. */
export const IconButton = forwardRef<HTMLButtonElement, Props>(function IconButton(
  { icon, label, tooltip, className, type = "button", ...rest }, ref,
) {
  return (
    <button ref={ref} type={type} className={"button icon-button " + (className ?? "")} aria-label={label}
      title={tooltip ?? label} {...rest}>
      <Icon name={icon} />
    </button>
  );
});

/** 컬렉션·쿼리·헤더·테스트 등 목록에 항목을 더하는 공통 ‘+’ 버튼입니다. */
export function AddButton({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return <IconButton icon="plus" label={label} className="add-button" disabled={disabled} onClick={onClick} />;
}
