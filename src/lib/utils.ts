import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// The project adds font sizes (text-micro, text-body, text-md) and state colors (text-ink, text-mute...)
// to the theme. tailwind-merge must know which `text-*` are sizes, or it drops one of a size + color pair.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['micro', 'body', 'md'] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
