"use client";

import { Toaster as Sonner, type ToasterProps } from "sonner";

/** App toaster, drawn with the theme's own card, border and text colours. */
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      theme="dark"
      position="bottom-right"
      closeButton
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius-xl)",
        } as React.CSSProperties
      }
      toastOptions={{ classNames: { description: "!text-muted-foreground font-mono text-[11px]" } }}
      {...props}
    />
  );
}
