import { useRef, type MouseEvent } from "react";

/** Close a modal dialog from a click outside its content. The press has to start
 * outside as well. When a slider or text selection is dragged past the edge,
 * WebKit sends the click to the dialog, which looks the same as a backdrop click. */
export function useBackdropClose(close: () => void) {
  const pressedOutside = useRef(false);
  return {
    onMouseDown: (e: MouseEvent<HTMLDialogElement>) => { pressedOutside.current = e.target === e.currentTarget; },
    onClick: (e: MouseEvent<HTMLDialogElement>) => {
      if (pressedOutside.current && e.target === e.currentTarget) close();
    },
  };
}
