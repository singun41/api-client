import { useCallback, useId, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent } from "react";
import { supportsPopover, useAnchoredPopup, useVisiblePopupOption } from "./anchoredPopup";

const headerNames = [
  "Accept", "Accept-Charset", "Accept-Encoding", "Accept-Language",
  "Access-Control-Request-Headers", "Access-Control-Request-Method", "Authorization",
  "Cache-Control", "Connection", "Content-Encoding", "Content-Language", "Content-Length",
  "Content-Type", "Cookie", "DNT", "Expect", "Forwarded", "From", "Host", "Idempotency-Key",
  "If-Match", "If-Modified-Since", "If-None-Match", "If-Range", "If-Unmodified-Since",
  "Origin", "Pragma", "Prefer", "Proxy-Authorization", "Range", "Referer",
  "Sec-Fetch-Dest", "Sec-Fetch-Mode", "Sec-Fetch-Site", "Sec-Fetch-User",
  "traceparent", "tracestate", "User-Agent", "Via",
  "X-API-Key", "X-Auth-Token", "X-Correlation-ID", "X-Forwarded-For", "X-Forwarded-Host",
  "X-Forwarded-Proto", "X-Request-ID", "X-Requested-With",
];

type Props = Omit<ComponentPropsWithoutRef<"input">, "value" | "onChange"> & {
  value: string;
  onChange: (name: string) => void;
};

export function HeaderNameInput({ value, onChange, ...props }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [composing, setComposing] = useState(false);
  const prefix = value.toLowerCase();
  const suggestions = prefix ? headerNames.filter((name) => name.toLowerCase().startsWith(prefix)) : [];
  const hasSuggestions = suggestions.length > 0 && (suggestions.length !== 1 || suggestions[0] !== value);
  const expanded = open && !composing && hasSuggestions;
  const optionId = (index: number) => id + "-option-" + index;

  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
  }, []);
  useAnchoredPopup(expanded, input, list, close, 236);
  useVisiblePopupOption(expanded, list, active);

  function choose(name: string) {
    onChange(name);
    close();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (composing || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (hasSuggestions && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const last = suggestions.length - 1;
      const down = event.key === "ArrowDown";
      setOpen(true);
      setActive((index) => index < 0 ? (down ? 0 : last) : Math.min(last, Math.max(0, index + (down ? 1 : -1))));
      return;
    }
    if (!expanded) return;
    switch (event.key) {
      case "Enter":
        event.preventDefault();
        choose(suggestions[active] ?? suggestions[0]);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close();
        break;
      case "Tab": {
        const name = suggestions[active];
        if (name && !event.shiftKey) choose(name);
        else close();
        break;
      }
    }
  }

  return (
    <>
      <input
        {...props}
        ref={input}
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        aria-activedescendant={expanded && suggestions[active] ? optionId(active) : undefined}
        value={value}
        onBlur={close}
        onChange={(event) => {
          onChange(event.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => { setComposing(false); setOpen(true); }}
        onKeyDown={onKeyDown}
      />
      {expanded && (
        <ul
          ref={list}
          id={id}
          className="dropdown-popup header-name-suggestions"
          role="listbox"
          aria-label="요청 헤더 이름 추천"
          popover={supportsPopover ? "manual" : undefined}
        >
          {suggestions.map((name, index) => (
            <li
              key={name}
              id={optionId(index)}
              className="dropdown-option"
              role="option"
              aria-selected={index === active}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => choose(name)}
            >
              {name}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
