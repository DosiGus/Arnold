/**
 * A new page of a card starts at its top. The card sits in an iframe whose
 * height grows with its content, so its own scroll position says nothing: what
 * scrolls is the chat around it, and `scrollIntoView` reaches that too.
 */
import { useEffect, useRef } from "react";

type Page = Pick<Document, "documentElement">;

/**
 * Brings the card's top into view when `page` differs from `shown`. Returns
 * the page now shown. The first one (`shown` undefined) is left alone: opening
 * a card must not move the chat.
 */
export function toTopOnChange(
  shown: string | undefined,
  page: string,
  doc: Page,
): string {
  if (shown !== undefined && shown !== page)
    doc.documentElement.scrollIntoView({ block: "start" });
  return page;
}

export function useTopOnChange(page: string) {
  const shown = useRef<string>(undefined);
  useEffect(() => {
    shown.current = toTopOnChange(shown.current, page, document);
  }, [page]);
}
