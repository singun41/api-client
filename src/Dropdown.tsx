import { useCallback, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { supportsPopover, useAnchoredPopup, useVisiblePopupOption } from "./anchoredPopup";

interface Option<Value> {
  value: Value;
  label: string;
}

interface Props<Value> {
  label: string;
  value: Value | undefined;
  options: readonly Option<Value>[];
  onChange: (value: Value) => void;
  renderLabel?: (option: Option<Value>) => ReactNode;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  required?: boolean;
}

export function Dropdown<const Value extends string | number>({
  label, value, options, onChange, renderLabel, placeholder, className, disabled = false, autoFocus, required,
}: Props<Value>) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLUListElement>(null);
  const search = useRef({ prefix: "", time: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const selected = options.findIndex((option) => option.value === value);
  const selectedOption = options[selected];
  const inactive = disabled || options.length === 0;
  const expanded = open && !inactive;
  const optionId = (index: number) => id + "-option-" + index;

  const close = useCallback(() => setOpen(false), []);
  useAnchoredPopup(expanded, trigger, popup, close);
  useVisiblePopupOption(expanded, popup, active);

  function openAt(index: number) {
    search.current = { prefix: "", time: 0 };
    setActive(index);
    setOpen(true);
  }

  function choose(index: number) {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
    if (options[index] && options[index].value !== value) onChange(options[index].value);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    switch (event.key) {
      case "Tab":
        if (expanded) choose(active);
        return;
      case "Escape":
        if (expanded) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus({ preventScroll: true });
        }
        return;
      case "Enter":
      case " ":
        if (!expanded) return; // A closed button handles activation through its click event.
        event.preventDefault();
        choose(active);
        return;
      case "ArrowDown":
      case "ArrowUp":
      case "Home":
      case "End":
      case "PageDown":
      case "PageUp": {
        event.preventDefault();
        const last = options.length - 1;
        if (!expanded) {
          openAt(event.key === "End" ? last : event.key === "Home" ? 0 : Math.max(0, selected));
          return;
        }
        if (event.key === "Home" || event.key === "End") {
          setActive(event.key === "Home" ? 0 : last);
          return;
        }
        const delta = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
        setActive(Math.max(0, Math.min(last, active + delta[event.key])));
        return;
      }
    }

    if (event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    const key = event.key.toLocaleLowerCase();
    const now = performance.now();
    const previous = expanded && now - search.current.time < 650 ? search.current.prefix : "";
    const cycling = previous === key;
    const prefix = cycling ? key : previous + key;
    const start = cycling || !previous ? (expanded ? active : selected) + 1 : active;
    const match = options.slice(start).concat(options.slice(0, start))
      .find((option) => option.label.toLocaleLowerCase().startsWith(prefix));
    if (!expanded) openAt(Math.max(0, selected));
    if (match) setActive(options.indexOf(match));
    search.current = { prefix, time: now };
  }

  return (
    <>
      <button
        ref={trigger}
        className={className ? "dropdown-trigger " + className : "dropdown-trigger"}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        aria-activedescendant={expanded && options[active] ? optionId(active) : undefined}
        aria-required={required}
        disabled={inactive}
        autoFocus={autoFocus}
        onClick={() => {
          trigger.current?.focus({ preventScroll: true });
          if (expanded) setOpen(false);
          else openAt(Math.max(0, selected));
        }}
        onBlur={(event) => { if (!popup.current?.contains(event.relatedTarget)) setOpen(false); }}
        onKeyDown={onKeyDown}
      >
        <span className={selected < 0 ? "dropdown-placeholder" : undefined}>
          {selectedOption ? renderLabel?.(selectedOption) ?? selectedOption.label : placeholder}
        </span>
        <span className="dropdown-chevron" aria-hidden="true" />
      </button>
      {expanded && (
        <ul
          ref={popup}
          id={id}
          className="dropdown-popup"
          role="listbox"
          aria-label={label}
          popover={supportsPopover ? "manual" : undefined}
          onKeyDown={onKeyDown}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={optionId(index)}
              className="dropdown-option"
              role="option"
              aria-label={option.label}
              aria-selected={index === selected}
              tabIndex={-1}
              data-active={index === active}
              onFocus={() => setActive(index)}
              onPointerMove={(event) => { if (event.pointerType === "mouse") setActive(index); }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <span>{renderLabel?.(option) ?? option.label}</span>
              {index === selected && <span className="dropdown-check" aria-hidden="true">✓</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
