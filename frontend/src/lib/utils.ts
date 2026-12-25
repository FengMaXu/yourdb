import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/*
 * shadcn/ui's base-nova components import { cn } from the npm package "cn", and `shadcn add`
 * installs that package into dependencies but not @base-ui/react. After every `shadcn add`:
 * point those imports here (from "@/lib/utils"), uninstall "cn", and install what the new
 * component imports with -D, so frontend/package.json dependencies stay main-process only.
 */

const twMerge = extendTailwindMerge({
    extend: {
        classGroups: {
            'font-size': [
                {
                    text: [
                        '2xs',
                        'caption',
                        'ui-xs',
                        'ui-sm',
                        'ui-base',
                        'ui-md',
                        'ui-lg',
                        'code',
                        'display-sm',
                        'display-md',
                        'display-lg',
                        'display-xl',
                        'display-hero',
                    ],
                },
            ],
            shadow: [
                {
                    shadow: [
                        'xs',
                        'sm',
                        'control',
                        'thumb',
                        'card',
                        'card-hover',
                        'card-active',
                        'card-selected',
                        'md',
                        'float',
                        'popover',
                        'composer',
                        'chip',
                        'preview-frame',
                        'shell',
                        'drawer-left',
                        'drawer-right',
                        'showcase',
                        'modal',
                    ],
                },
            ],
            z: [
                {
                    z: [
                        'raised',
                        'sticky',
                        'drawer',
                        'popover',
                        'modal',
                        'preview',
                        'preview-content',
                        'preview-controls',
                        'drag-overlay',
                        'skip',
                    ],
                },
            ],
        },
    },
});

/** Joins class names and lets a later Tailwind utility replace a conflicting earlier one. */
export function cn(...inputs: ClassValue[]): string {
    return twMerge(clsx(inputs));
}
