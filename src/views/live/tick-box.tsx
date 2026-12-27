import { Checkbox } from "@openai/apps-sdk-ui/components/Checkbox";
import type { ComponentProps } from "react";

/**
 * The tick at the end of a row, sized for a thumb between two sets. The
 * library draws 18 px and only those react; here the box has 24 px and an
 * unseen area of 48 × 40 px around it takes the tap. It ends where the field
 * beside it and the row below begin.
 */
export function TickBox({
  className = "",
  ...props
}: Omit<ComponentProps<typeof Checkbox>, "label">) {
  return (
    <Checkbox
      {...props}
      className={`shrink-0 [&>button]:size-6 [&>button]:max-w-none [&>button]:before:absolute [&>button]:before:-inset-y-[9px] [&>button]:before:-right-[17px] [&>button]:before:-left-[9px] [&>button]:before:content-[''] ${className}`}
    />
  );
}
