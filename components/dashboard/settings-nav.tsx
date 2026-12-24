"use client";

import { useEffect, useMemo, useState } from "react";
import { useVatSettingsOffered } from "@/components/dashboard/vat/vat-settings";
import { cn } from "@/lib/utils";

export interface SettingsSection {
  id: string;
  label: string;
}

/**
 * Anchor nav for the settings column. The active pill is driven by what is
 * actually on screen rather than by click state, so deep links and scrolling
 * both keep it honest.
 */
export function SettingsNav({ sections: allSections }: { sections: SettingsSection[] }) {
  const vatOffered = useVatSettingsOffered();
  const sections = useMemo(
    () => allSections.filter((section) => section.id !== "vat" || vatOffered),
    [allSections, vatOffered],
  );
  const [activeId, setActiveId] = useState(sections[0]?.id);

  useEffect(() => {
    const elements = sections
      .map((section) => document.getElementById(section.id))
      .filter((el): el is HTMLElement => el !== null);

    if (elements.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActiveId(visible[0].target.id);
      },
      // Bias the band towards the top of the viewport so the heading you are
      // reading wins, not the one still below the fold.
      { rootMargin: "-80px 0px -60% 0px", threshold: 0 }
    );

    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [sections]);

  return (
    <nav
      aria-label="Settings sections"
      className="min-w-0 lg:sticky lg:top-6"
    >
      <label className="block space-y-1.5 text-sm font-medium lg:hidden">
        Settings section
        <select
          value=""
          onChange={(event) => {
            const id = event.target.value;
            if (!id) return;
            setActiveId(id);
            if (window.location.hash !== `#${id}`) window.history.pushState(null, "", `#${id}`);
            const section = document.getElementById(id);
            section?.scrollIntoView();
            section?.focus({ preventScroll: true });
          }}
          className="block h-11 w-full rounded-xl border border-border bg-card px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="" disabled>Jump to a section</option>
          {sections.map((section) => (
            <option key={section.id} value={section.id}>{section.label}</option>
          ))}
        </select>
      </label>
      <div className="hidden flex-col gap-0.5 lg:flex">
        {sections.map((section) => {
          const active = section.id === activeId;
          return (
            <a
              key={section.id}
              href={`#${section.id}`}
              aria-current={active ? "true" : undefined}
              className={cn(
                "flex-none whitespace-nowrap rounded-[9px] px-3 py-2.5 text-[13px] transition-colors",
                active
                  ? "bg-secondary font-semibold text-foreground"
                  : "font-medium text-muted-foreground hover:text-foreground"
              )}
            >
              {section.label}
            </a>
          );
        })}
      </div>
    </nav>
  );
}
