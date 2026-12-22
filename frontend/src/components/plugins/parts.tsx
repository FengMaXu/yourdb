import React from 'react';
import { cn } from '@/lib/utils';

export const MCP_CODE = 'font-mono text-[0.8rem] md:text-[0.8rem]';

/** A status pill: a dot and a label in the status colours; a live one's dot breathes. */
export function McpStatus({ label, fg, bg, live }: { label: string; fg: string; bg: string; live?: boolean }) {
    return (
        <span className="inline-flex h-5 items-center gap-[5px] rounded-full px-2 text-[0.72rem] leading-none font-[550] whitespace-nowrap" style={{ color: fg, background: bg }}>
            <span className={cn('size-[5px] flex-none rounded-full bg-current', live && 'animate-ring-pulse')} aria-hidden="true" />
            {label}
        </span>
    );
}

/** A neutral pill, such as "preset". */
export function McpBadge({ children }: { children: React.ReactNode }) {
    return <span className="inline-flex h-5 items-center rounded-full bg-muted px-2 text-[0.72rem] leading-none font-[550] whitespace-nowrap text-body">{children}</span>;
}

/** A small coloured dot; a live one sends out a fading copy of itself. */
export function McpDot({ color, live }: { color: string; live?: boolean }) {
    return (
        <span className="relative size-[7px] flex-none rounded-full bg-current" style={{ color }} aria-hidden="true">
            {live && <span className="absolute inset-0 animate-dot-pulse rounded-[inherit] bg-current" />}
        </span>
    );
}

/** The square brand-tinted icon tile beside a plugin's name; grey when the plugin is off. */
export function McpIconTile({ off = false, children }: { off?: boolean; children: React.ReactNode }) {
    return (
        <span
            className={cn(
                'grid size-10 flex-none place-items-center rounded-lg transition-colors [&_svg]:size-[18px]',
                off ? 'bg-muted text-faint shadow-[inset_0_0_0_1px_var(--border)]' : 'bg-brand-soft text-brand shadow-[var(--shadow-icon-tile)]',
            )}
            aria-hidden="true"
        >
            {children}
        </span>
    );
}

/** Turns off every animation and transition below this element when the reader asks for less motion. */
export const REDUCED_MOTION = 'motion-reduce:**:animate-none motion-reduce:**:transition-none';
