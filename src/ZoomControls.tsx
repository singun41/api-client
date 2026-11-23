import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

const defaultZoom = 100;
const zoomStep = 10;
const minZoom = 70;
const maxZoom = 130;
const zoomStorageKey = "api-client.zoom-percent";

function readStoredZoom() {
  try {
    const stored = Number(window.localStorage.getItem(zoomStorageKey));
    if (stored >= minZoom && stored <= maxZoom && stored % zoomStep === 0) return stored;
  } catch (error) {
    console.error("저장된 화면 배율을 읽지 못했습니다.", error);
  }
  return defaultZoom;
}

function storeZoom(zoom: number) {
  try {
    window.localStorage.setItem(zoomStorageKey, String(zoom));
  } catch (error) {
    console.error("화면 배율을 저장하지 못했습니다.", error);
  }
}

export function ZoomControls() {
  const available = isTauri();
  const [zoom, setZoom] = useState(defaultZoom);
  const appliedZoom = useRef<number | null>(null);
  const pendingZoom = useRef(Promise.resolve());

  const changeZoom = useCallback((change: (current: number) => number) => {
    if (!available) return;

    pendingZoom.current = pendingZoom.current.then(async () => {
      const currentZoom = appliedZoom.current ?? defaultZoom;
      const nextZoom = Math.min(maxZoom, Math.max(minZoom, change(currentZoom)));
      if (nextZoom === appliedZoom.current) return;

      await getCurrentWebview().setZoom(nextZoom / 100);
      appliedZoom.current = nextZoom;
      setZoom(nextZoom);
      storeZoom(nextZoom);
    }).catch((error: unknown) => {
      console.error("화면 배율을 변경하지 못했습니다.", error);
    });
  }, [available]);

  useEffect(() => {
    if (!available) return;

    changeZoom(readStoredZoom);
    const isMac = navigator.platform.startsWith("Mac");

    function onKeyDown(event: KeyboardEvent) {
      const hasModifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!hasModifier || event.altKey || event.isComposing || event.defaultPrevented) return;

      let delta: number;
      if (event.key === "+" || event.key === "=") delta = zoomStep;
      else if (event.key === "-") delta = -zoomStep;
      else return;

      event.preventDefault();
      changeZoom((current) => current + delta);
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [available, changeZoom]);

  return (
    <div className="zoom-controls" role="group" aria-label="화면 배율">
      <button className="button subtle-button" type="button" aria-label="화면 축소" title="화면 축소"
        disabled={!available || zoom <= minZoom} onClick={() => changeZoom((current) => current - zoomStep)}>−</button>
      <button className="button subtle-button zoom-reset" type="button"
        aria-label={`현재 배율 ${zoom}%, 기본 배율로 돌아가기`} title="기본 배율(100%)로 돌아가기"
        disabled={!available} onClick={() => changeZoom(() => defaultZoom)}>{zoom}%</button>
      <button className="button subtle-button" type="button" aria-label="화면 확대" title="화면 확대"
        disabled={!available || zoom >= maxZoom} onClick={() => changeZoom((current) => current + zoomStep)}>+</button>
    </div>
  );
}
